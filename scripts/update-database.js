// =========================================
// DATABASE UPDATE FOR AGRI CONNECT
// Run from VS Code: NPM Scripts > update-database
// Safe to run again: it skips anything that is already done.
// It only ADDS columns, tables and data (and hides two placeholder products).
// It never deletes anything.
// =========================================
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const bcrypt = require('bcryptjs');
const db = require('../db');

// Demo passwords (they meet the "1 number + 1 special character" rule).
// Every sample farmer below signs in with the Farmer password.
const DEMO_PASSWORDS = {
  Farmer: 'Farmer123!',
  Customer: 'Customer123!',
  Admin: 'Admin123!'
};

async function columnExists(table, column) {
  const [rows] = await db.query(
    `SELECT 1 FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column]
  );
  return rows.length > 0;
}

async function addColumn(table, column, definition) {
  if (await columnExists(table, column)) {
    console.log(`  - ${table}.${column} already exists`);
    return false;
  }
  await db.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`);
  console.log(`  + added ${table}.${column}`);
  return true;
}

// Lets a column be empty (used for imported sample products that don't have every detail)
async function allowEmpty(table, column, type) {
  const [rows] = await db.query(
    `SELECT IS_NULLABLE FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column]
  );
  if (rows.length && rows[0].IS_NULLABLE === 'NO') {
    await db.query(`ALTER TABLE \`${table}\` MODIFY \`${column}\` ${type} NULL`);
    console.log(`  + ${table}.${column} can now be empty`);
  }
}

const slug = text => text.toLowerCase().replace(/[^a-z0-9]+/g, '');
const fixParish = parish => (parish === 'St Thomas' ? 'St. Thomas' : parish);

function parseShortDate(text) {
  // "5 Oct 2026" -> "2026-10-05"
  const date = new Date(`${text} UTC`);
  return isNaN(date) ? null : date.toISOString().slice(0, 10);
}


async function main() {
  // ---------------------------------------------------------
  console.log('\n1. Listing columns on Product');
  await addColumn('Product', 'Description', 'TEXT NULL');
  await addColumn('Product', 'Unit', 'VARCHAR(20) NULL');
  await addColumn('Product', 'Parish', 'VARCHAR(50) NULL');
  await addColumn('Product', 'Pickup_location', 'VARCHAR(255) NULL');
  await addColumn('Product', 'Farm_pickup', 'BOOLEAN NOT NULL DEFAULT TRUE');
  await addColumn('Product', 'Delivery', 'BOOLEAN NOT NULL DEFAULT FALSE');
  const statusIsNew = await addColumn('Product', 'Status',
    "ENUM('Pending','Approved','Rejected') NOT NULL DEFAULT 'Pending'");
  if (statusIsNew) {
    await db.query("UPDATE Product SET Status = 'Approved'");
    console.log('  + marked existing products as Approved');
  }
  await addColumn('Product', 'Created_at', 'DATETIME DEFAULT CURRENT_TIMESTAMP');
  await addColumn('Product', 'Subcategory', 'VARCHAR(50) NULL');
  await addColumn('Product', 'Tag', 'VARCHAR(50) NULL');

  // ---------------------------------------------------------
  console.log('\n2. Detail tables');
  await db.query(`
    CREATE TABLE IF NOT EXISTS Crop_Detail (
      Product_id       INT PRIMARY KEY,
      Variety          VARCHAR(100) NOT NULL,
      Harvest_date     DATE NOT NULL,
      Growing_method   VARCHAR(30),
      Min_order        INT,
      Grade            VARCHAR(50),
      Spray_use        VARCHAR(255),
      Storage          VARCHAR(255),
      Packaging        VARCHAR(100),
      Certificate_file VARCHAR(255),
      FOREIGN KEY (Product_id) REFERENCES Product(Product_id) ON DELETE CASCADE
    )`);
  await db.query(`
    CREATE TABLE IF NOT EXISTS Livestock_Detail (
      Product_id      INT PRIMARY KEY,
      Species_breed   VARCHAR(100) NOT NULL,
      Sex             VARCHAR(20),
      Age             VARCHAR(50),
      Live_weight     DECIMAL(7,2),
      Animal_id       VARCHAR(50),
      Health          VARCHAR(255),
      Transport       VARCHAR(255),
      Vet_record_file VARCHAR(255),
      FOREIGN KEY (Product_id) REFERENCES Product(Product_id) ON DELETE CASCADE
    )`);
  await db.query(`
    CREATE TABLE IF NOT EXISTS Product_Image (
      Image_id   INT AUTO_INCREMENT PRIMARY KEY,
      Product_id INT NOT NULL,
      Image_path VARCHAR(255) NOT NULL,
      Sort_order INT NOT NULL DEFAULT 0,
      FOREIGN KEY (Product_id) REFERENCES Product(Product_id) ON DELETE CASCADE
    )`);
  // The website still requires these for new listings; the database allows them
  // to be empty so the imported sample products fit.
  await allowEmpty('Crop_Detail', 'Grade', 'VARCHAR(50)');
  await allowEmpty('Crop_Detail', 'Spray_use', 'VARCHAR(255)');
  await allowEmpty('Crop_Detail', 'Storage', 'VARCHAR(255)');
  await allowEmpty('Livestock_Detail', 'Sex', 'VARCHAR(20)');
  await allowEmpty('Livestock_Detail', 'Age', 'VARCHAR(50)');
  await allowEmpty('Livestock_Detail', 'Live_weight', 'DECIMAL(7,2)');
  await allowEmpty('Livestock_Detail', 'Health', 'VARCHAR(255)');
  await allowEmpty('Livestock_Detail', 'Transport', 'VARCHAR(255)');
  console.log('  + Crop_Detail, Livestock_Detail and Product_Image ready');

  // ---------------------------------------------------------
  console.log('\n3. Farm names');
  await addColumn('Farmer', 'Farm_name', 'VARCHAR(100) NULL');
  const [named] = await db.query(
    `UPDATE Farmer f JOIN \`User\` u ON u.User_id = f.User_id
     SET f.Farm_name = CONCAT(u.L_name, ' Family Farm')
     WHERE f.Farm_name IS NULL`);
  if (named.affectedRows) console.log(`  + gave ${named.affectedRows} existing farmer(s) a farm name`);

  // ---------------------------------------------------------
  console.log('\n4. Order and payment columns');
  await addColumn('Order', 'Delivery_method', "VARCHAR(20) NOT NULL DEFAULT 'Delivery'");
  await addColumn('Order', 'Recipient_name', 'VARCHAR(100) NULL');
  await addColumn('Order', 'Recipient_phone', 'VARCHAR(20) NULL');
  await addColumn('Order', 'Delivery_address', 'VARCHAR(255) NULL');
  await addColumn('Order', 'Delivery_parish', 'VARCHAR(50) NULL');
  await addColumn('Order', 'Delivery_fee', 'DECIMAL(10,2) NOT NULL DEFAULT 0');
  await addColumn('Payment', 'Payment_method', 'VARCHAR(30) NULL');

  // ---------------------------------------------------------
  console.log('\n5. Securing sample passwords');
  const [users] = await db.query('SELECT User_id, Email, Role, Password_hash FROM `User`');
  let changed = 0;
  for (const user of users) {
    if (user.Password_hash && user.Password_hash.startsWith('$2')) continue;   // already hashed
    const password = DEMO_PASSWORDS[user.Role] || 'Welcome123!';
    await db.query('UPDATE `User` SET Password_hash = ? WHERE User_id = ?',
      [await bcrypt.hash(password, 10), user.User_id]);
    console.log(`  + ${user.Email} (${user.Role}) can now sign in with: ${password}`);
    changed++;
  }
  if (changed === 0) console.log('  - all passwords were already hashed');

  // ---------------------------------------------------------
  console.log('\n6. Importing the marketplace products from js/product-data.js');
  const dataFile = path.join(__dirname, '..', 'js', 'product-data.js');
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(`${fs.readFileSync(dataFile, 'utf8')}\nthis.productData = productData;`, sandbox);
  const products = sandbox.productData;

  // Real image file names (so "img/goat-cheese.jpg" finds "img/Goat-Cheese.jpg")
  const imageFiles = fs.readdirSync(path.join(__dirname, '..', 'img'));
  const realImagePath = image => {
    const name = path.basename(image);
    const match = imageFiles.find(file => file.toLowerCase() === name.toLowerCase());
    return match ? `img/${match}` : image;
  };

  const farmerPasswordHash = await bcrypt.hash(DEMO_PASSWORDS.Farmer, 10);
  const farmerIds = new Map();   // farm name -> Farmer_id
  let radaCounter = 1001;
  let addedFarmers = 0;
  let addedProducts = 0;

  for (const p of Object.values(products)) {
    const farmName = p.farmerFarm.replace('⌄', '').trim();
    const [first, ...rest] = p.farmerName.split('·')[0].trim().split(' ');
    const last = rest.join(' ') || 'Farmer';
    const parish = fixParish(p.parish);

    // --- The farmer (one account per farm) ---
    if (!farmerIds.has(farmName)) {
      const email = `${slug(farmName)}@example.com`;
      const [found] = await db.query(
        'SELECT f.Farmer_id FROM `User` u JOIN Farmer f ON f.User_id = u.User_id WHERE u.Email = ?', [email]);
      if (found.length) {
        farmerIds.set(farmName, found[0].Farmer_id);
      } else {
        const [userResult] = await db.query(
          "INSERT INTO `User` (F_name, L_name, Email, Phone_num, Parish, Role, Password_hash) VALUES (?, ?, ?, ?, ?, 'Farmer', ?)",
          [first, last, email, `876-555-${String(radaCounter).slice(-4)}`, parish, farmerPasswordHash]);
        const [farmerResult] = await db.query(
          'INSERT INTO Farmer (User_id, Farm_parish, Farm_name) VALUES (?, ?, ?)',
          [userResult.insertId, parish, farmName]);
        let radaNumber = `RADA-${radaCounter}`;
        const [taken] = await db.query('SELECT 1 FROM RADA_Record WHERE RADA_reg_num = ?', [radaNumber]);
        if (taken.length) radaNumber = `RADA-${radaCounter}-${farmerResult.insertId}`;
        await db.query(
          "INSERT INTO RADA_Record (Farmer_id, RADA_reg_num, Verif_status, Verif_date) VALUES (?, ?, 'Verified', '2026-11-01')",
          [farmerResult.insertId, radaNumber]);
        farmerIds.set(farmName, farmerResult.insertId);
        addedFarmers++;
      }
      radaCounter++;
    }
    const farmerId = farmerIds.get(farmName);

    // --- The product ---
    const [exists] = await db.query('SELECT 1 FROM Product WHERE Farmer_id = ? AND Name = ?', [farmerId, p.title]);
    if (exists.length) continue;

    const [group, subcategory] = p.category.split(' - ');
    const category = group.trim() === 'Livestock' ? 'Livestock' : 'Crops';
    const image = realImagePath(p.image);

    const [productResult] = await db.query(
      `INSERT INTO Product
         (Farmer_id, Name, Category, Subcategory, Tag, Quantity, Price, Image, Description, Unit,
          Parish, Pickup_location, Farm_pickup, Delivery, Status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, TRUE, TRUE, 'Approved')`,
      [farmerId, p.title, category, subcategory ? subcategory.trim() : null, p.tag, p.stock, p.price,
       image, p.description, p.unit, parish, `${farmName}, ${parish}`]);
    const productId = productResult.insertId;

    const isLiveAnimal = category === 'Livestock' && (p.unit === 'head' || p.unit === 'bird');
    if (isLiveAnimal) {
      const pounds = parseFloat(p.detail3);
      const weightKg = /lb/i.test(p.detail3) && pounds ? Math.round(pounds * 0.4536 * 10) / 10 : null;
      const sex = /buck|ram|boar|bull/i.test(p.title) ? 'Male' : (/hen|doe|ewe|sow|cow/i.test(p.title) ? 'Female' : null);
      await db.query(
        `INSERT INTO Livestock_Detail (Product_id, Species_breed, Sex, Age, Live_weight, Health, Transport)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [productId, p.detail1, sex, p.detail2, weightKg, p.detail4, p.farmDesc]);
    } else {
      await db.query(
        `INSERT INTO Crop_Detail (Product_id, Variety, Harvest_date, Growing_method, Min_order, Spray_use, Storage)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [productId, p.detail1, parseShortDate(p.detail3) || '2026-11-01', p.detail2.slice(0, 30),
         p.unit === 'lb' ? 5 : 1, p.farmDesc.slice(0, 255), p.detail4]);
    }
    await db.query('INSERT INTO Product_Image (Product_id, Image_path, Sort_order) VALUES (?, ?, 0)', [productId, image]);
    addedProducts++;
  }
  console.log(`  + added ${addedFarmers} farmer account(s) and ${addedProducts} product(s)`);
  if (addedFarmers) console.log(`  + sample farmers sign in with <farmname>@example.com and: ${DEMO_PASSWORDS.Farmer}`);

  // ---------------------------------------------------------
  console.log('\n7. Hiding the two placeholder products from the very first database script');
  const [hidden] = await db.query(
    `UPDATE Product SET Status = 'Rejected'
     WHERE Name IN ('Irish Potatoes', 'Scotch Bonnet Peppers') AND Image IS NULL AND Status = 'Approved'
       AND Product_id NOT IN (SELECT Product_id FROM Crop_Detail)
       AND Product_id NOT IN (SELECT Product_id FROM Livestock_Detail)`);
  console.log(hidden.affectedRows ? `  + hid ${hidden.affectedRows} placeholder product(s)` : '  - nothing to hide');

  // ---------------------------------------------------------
  console.log('\n8. Product reviews');
  await db.query(`
    CREATE TABLE IF NOT EXISTS Review (
      Review_id   INT AUTO_INCREMENT PRIMARY KEY,
      Product_id  INT NOT NULL,
      Customer_id INT NOT NULL,
      Rating      TINYINT NOT NULL,
      Comment     VARCHAR(500) NULL,
      Created_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY one_review_per_buyer (Product_id, Customer_id),
      FOREIGN KEY (Product_id)  REFERENCES Product(Product_id) ON DELETE CASCADE,
      FOREIGN KEY (Customer_id) REFERENCES Customer(Customer_id) ON DELETE CASCADE
    )`);
  console.log('  + Review table ready');

  // ---------------------------------------------------------
  console.log('\n9. Admin accounts and access levels');
  // Every Admin user needs a row in the Admin table (it holds their access level)
  const [added] = await db.query(
    `INSERT INTO Admin (User_id, Access_level)
     SELECT u.User_id, 'Full' FROM \`User\` u
     WHERE u.Role = 'Admin' AND NOT EXISTS (SELECT 1 FROM Admin a WHERE a.User_id = u.User_id)`);
  console.log(added.affectedRows ? `  + gave ${added.affectedRows} admin(s) Full access` : '  - every admin already has an access level');
  // Old or empty access levels become Full, so nobody is locked out
  await db.query("UPDATE Admin SET Access_level = 'Full' WHERE Access_level IS NULL OR Access_level NOT IN ('Full', 'Operations', 'Support')");

  // ---------------------------------------------------------
  console.log('\n10. Disputes (buyers report a problem with an order; admins resolve it)');
  await db.query(`
    CREATE TABLE IF NOT EXISTS Dispute (
      Dispute_id      INT AUTO_INCREMENT PRIMARY KEY,
      Order_id        INT NOT NULL,
      Customer_id     INT NOT NULL,
      Reason          VARCHAR(60) NOT NULL,
      Description     VARCHAR(1000) NOT NULL,
      Status          ENUM('Open','Awaiting response','Resolved') NOT NULL DEFAULT 'Open',
      Outcome         ENUM('Full refund','Partial refund','Replacement','No refund') NULL,
      Refund_amount   DECIMAL(10,2) NULL,
      Resolution_note VARCHAR(1000) NULL,
      Created_at      DATETIME DEFAULT CURRENT_TIMESTAMP,
      Resolved_at     DATETIME NULL,
      Resolved_by     INT NULL,
      FOREIGN KEY (Order_id)    REFERENCES \`Order\`(Order_id) ON DELETE CASCADE,
      FOREIGN KEY (Customer_id) REFERENCES Customer(Customer_id) ON DELETE CASCADE,
      FOREIGN KEY (Resolved_by) REFERENCES Admin(Admin_id) ON DELETE SET NULL
    )`);
  console.log('  + Dispute table ready');
  await db.query(`
    CREATE TABLE IF NOT EXISTS Dispute_Event (
      Event_id   INT AUTO_INCREMENT PRIMARY KEY,
      Dispute_id INT NOT NULL,
      Actor      VARCHAR(20) NOT NULL,          -- Buyer, Farmer or Admin
      Actor_name VARCHAR(100) NULL,
      Note       VARCHAR(1000) NOT NULL,
      Created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (Dispute_id) REFERENCES Dispute(Dispute_id) ON DELETE CASCADE
    )`);
  console.log('  + Dispute_Event table ready (the case history)');

  // ---------------------------------------------------------
  console.log('\n11. Marketplace settings (admin Settings page)');
  await db.query(`
    CREATE TABLE IF NOT EXISTS Platform_Setting (
      Setting_key   VARCHAR(50) PRIMARY KEY,
      Setting_value VARCHAR(255) NOT NULL,
      Updated_at    DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      Updated_by    INT NULL,
      FOREIGN KEY (Updated_by) REFERENCES Admin(Admin_id) ON DELETE SET NULL
    )`);
  const defaults = [
    ['require_farmer_verification', 'true'],   // farmers need RADA verification before publishing
    ['review_new_listings', 'true'],           // new listings wait for an admin before going live
    ['maintenance_mode', 'false'],             // pauses new orders
    ['support_email', 'support@agriconnect.jm']
  ];
  for (const [key, value] of defaults) {
    await db.query('INSERT IGNORE INTO Platform_Setting (Setting_key, Setting_value) VALUES (?, ?)', [key, value]);
  }
  console.log('  + Platform_Setting table ready, with default settings');

  // ---------------------------------------------------------
  console.log('\n12. Report downloads');
  // The Reports table is in the original design; this adds what the Reports page records
  await addColumn('Reports', 'Row_count', 'INT NULL');

  // ---------------------------------------------------------
  console.log('\n13. Farm profile details (public farm page)');
  await addColumn('Farmer', 'Farm_location', 'VARCHAR(100) NULL');   // town or district, e.g. "New Forest"
  await addColumn('Farmer', 'Farm_bio', 'VARCHAR(1000) NULL');       // "About the farm"
  await addColumn('Farmer', 'Farm_photo', 'VARCHAR(255) NULL');      // cover photo for the farm page

  // ---------------------------------------------------------
  console.log('\n14. Messages between buyers and farmers');
  await db.query(`
    CREATE TABLE IF NOT EXISTS Conversation (
      Conversation_id INT AUTO_INCREMENT PRIMARY KEY,
      Customer_id     INT NOT NULL,
      Farmer_id       INT NOT NULL,
      Product_id      INT NULL,                     -- the product the buyer first asked about
      Created_at      DATETIME DEFAULT CURRENT_TIMESTAMP,
      Last_message_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY one_chat_per_pair (Customer_id, Farmer_id),
      FOREIGN KEY (Customer_id) REFERENCES Customer(Customer_id) ON DELETE CASCADE,
      FOREIGN KEY (Farmer_id)   REFERENCES Farmer(Farmer_id) ON DELETE CASCADE,
      FOREIGN KEY (Product_id)  REFERENCES Product(Product_id) ON DELETE SET NULL
    )`);
  console.log('  + Conversation table ready');
  await db.query(`
    CREATE TABLE IF NOT EXISTS Message (
      Message_id      INT AUTO_INCREMENT PRIMARY KEY,
      Conversation_id INT NOT NULL,
      Sender_role     ENUM('Buyer','Farmer') NOT NULL,
      Body            VARCHAR(2000) NOT NULL,
      Created_at      DATETIME DEFAULT CURRENT_TIMESTAMP,
      Read_at         DATETIME NULL,                 -- when the other person saw it
      FOREIGN KEY (Conversation_id) REFERENCES Conversation(Conversation_id) ON DELETE CASCADE
    )`);
  console.log('  + Message table ready');

  // ---------------------------------------------------------
  console.log('\n15. Forgot password (admins set a temporary password)');
  await db.query(`
    CREATE TABLE IF NOT EXISTS Password_Reset_Request (
      Request_id    INT AUTO_INCREMENT PRIMARY KEY,
      User_id       INT NOT NULL,
      Phone_given   VARCHAR(20) NULL,           -- the phone number typed on the form, to compare with the account
      Status        ENUM('Pending','Completed','Dismissed') NOT NULL DEFAULT 'Pending',
      Created_at    DATETIME DEFAULT CURRENT_TIMESTAMP,
      Handled_at    DATETIME NULL,
      Handled_by    INT NULL,
      FOREIGN KEY (User_id)    REFERENCES \`User\`(User_id) ON DELETE CASCADE,
      FOREIGN KEY (Handled_by) REFERENCES Admin(Admin_id) ON DELETE SET NULL
    )`);
  console.log('  + Password_Reset_Request table ready');
  // After signing in with a temporary password, the person must choose a new one
  await addColumn('User', 'Must_change_password', 'TINYINT(1) NOT NULL DEFAULT 0');

  // ---------------------------------------------------------
  console.log('\n16. Farmer payouts');
  await db.query(`
    CREATE TABLE IF NOT EXISTS Payout_Method (
      Farmer_id      INT PRIMARY KEY,
      Bank_name      VARCHAR(60) NOT NULL,
      Account_holder VARCHAR(100) NOT NULL,
      Account_last4  CHAR(4) NOT NULL,            -- only the last 4 digits are stored on the site
      Schedule       ENUM('Weekly','Every two weeks','Monthly') NOT NULL DEFAULT 'Weekly',
      Updated_at     DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      FOREIGN KEY (Farmer_id) REFERENCES Farmer(Farmer_id) ON DELETE CASCADE
    )`);
  console.log('  + Payout_Method table ready');
  await db.query(`
    CREATE TABLE IF NOT EXISTS Payout (
      Payout_id    INT AUTO_INCREMENT PRIMARY KEY,
      Farmer_id    INT NOT NULL,
      Amount       DECIMAL(10,2) NOT NULL,
      Status       ENUM('Requested','Paid','Cancelled') NOT NULL DEFAULT 'Requested',
      Requested_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      Paid_at      DATETIME NULL,
      Paid_by      INT NULL,
      FOREIGN KEY (Farmer_id) REFERENCES Farmer(Farmer_id) ON DELETE CASCADE,
      FOREIGN KEY (Paid_by)   REFERENCES Admin(Admin_id) ON DELETE SET NULL
    )`);
  console.log('  + Payout table ready');
  await db.query(`
    CREATE TABLE IF NOT EXISTS Payout_Item (
      Payout_id INT NOT NULL,
      Order_id  INT NOT NULL,
      Amount    DECIMAL(10,2) NOT NULL,            -- the farmer's earnings from this order
      PRIMARY KEY (Payout_id, Order_id),
      FOREIGN KEY (Payout_id) REFERENCES Payout(Payout_id) ON DELETE CASCADE,
      FOREIGN KEY (Order_id)  REFERENCES \`Order\`(Order_id) ON DELETE CASCADE
    )`);
  console.log('  + Payout_Item table ready (which orders each payout covers)');

  // ---------------------------------------------------------
  console.log('\n17. Personal settings (settings.html)');
  await db.query(`
    CREATE TABLE IF NOT EXISTS User_Setting (
      User_id         INT PRIMARY KEY,
      Notify_orders   TINYINT(1) NOT NULL DEFAULT 1,   -- bell: order updates
      Notify_messages TINYINT(1) NOT NULL DEFAULT 1,   -- bell: new chat messages
      Notify_cases    TINYINT(1) NOT NULL DEFAULT 1,   -- bell: reported problems (disputes)
      Notify_listings TINYINT(1) NOT NULL DEFAULT 1,   -- bell: listing reviews and verification (farmers)
      Show_farm_page  TINYINT(1) NOT NULL DEFAULT 1,   -- farmers: public farm page visible
      Updated_at      DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      FOREIGN KEY (User_id) REFERENCES \`User\`(User_id) ON DELETE CASCADE
    )`);
  console.log('  + User_Setting table ready');

  // ---------------------------------------------------------
  console.log('\n18. Favourite products (the heart button on the marketplace)');
  await db.query(`
    CREATE TABLE IF NOT EXISTS Favorite (
      User_id    INT NOT NULL,
      Product_id INT NOT NULL,
      Created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (User_id, Product_id),
      FOREIGN KEY (User_id)    REFERENCES \`User\`(User_id)       ON DELETE CASCADE,
      FOREIGN KEY (Product_id) REFERENCES Product(Product_id)     ON DELETE CASCADE
    )`);
  console.log('  + Favorite table ready');

  // ---------------------------------------------------------
  console.log('\n19. Card payments with Stripe (test mode)');
  // An order paid by card waits as "Awaiting payment" until Stripe confirms the payment.
  // Farmers never see an order until it's paid.
  await db.query(`ALTER TABLE \`Order\` MODIFY Status
    ENUM('Awaiting payment','Pending','Confirmed','Shipped','Delivered','Cancelled') DEFAULT 'Pending'`);
  console.log('  + Order.Status can be "Awaiting payment"');
  await db.query(`ALTER TABLE Payment MODIFY Payment_status
    ENUM('Pending','Completed','Failed','Refunded','Partly refunded') DEFAULT 'Pending'`);
  console.log('  + Payment.Payment_status can be "Partly refunded"');
  await addColumn('Payment', 'Stripe_session_id', 'VARCHAR(255) NULL');            // the Stripe Checkout page for this order
  await addColumn('Payment', 'Refunded_amount', 'DECIMAL(10,2) NOT NULL DEFAULT 0'); // money sent back to the card so far
  await addColumn('Payment', 'Paid_at', 'DATETIME NULL');
  // Older orders said "Debit card" / "Credit card"; Stripe takes both, so they're now just "Card"
  await db.query("UPDATE Payment SET Payment_method = 'Card' WHERE Payment_method IN ('Debit card', 'Credit card')");

  // ---------------------------------------------------------
  console.log('\n20. My listings page and Stripe payouts to farmers');
  // Paused = the farmer hid it for now. Removed = the farmer deleted it, but it has orders, so it's kept for records.
  await db.query(`ALTER TABLE Product MODIFY Status
    ENUM('Pending','Approved','Rejected','Paused','Removed') NOT NULL DEFAULT 'Pending'`);
  console.log('  + Product.Status can be "Paused" or "Removed"');
  await addColumn('Product', 'Updated_at', 'DATETIME NULL');
  await addColumn('Farmer', 'Stripe_account_id', 'VARCHAR(255) NULL');   // the farmer's Stripe (Connect) account for payouts
  await addColumn('Payout', 'Stripe_transfers', 'TEXT NULL');            // Stripe transfer ids, one per order
  await addColumn('Payout', 'Note', 'VARCHAR(255) NULL');

  // ---------------------------------------------------------
  console.log('\n21. Community safety: reported messages, suspensions and bans');
  await addColumn('User', 'Account_status', "ENUM('Active','Suspended','Banned') NOT NULL DEFAULT 'Active'");
  await addColumn('User', 'Suspended_until', 'DATETIME NULL');     // only for timed suspensions
  await addColumn('User', 'Restriction_reason', 'VARCHAR(500) NULL');
  await addColumn('Message', 'Removed_at', 'DATETIME NULL');        // hidden by an admin
  await addColumn('Message', 'Removed_by', 'INT NULL');
  await db.query(`
    CREATE TABLE IF NOT EXISTS Message_Report (
      Report_id        INT AUTO_INCREMENT PRIMARY KEY,
      Message_id       INT NOT NULL,
      Reporter_user_id INT NULL,                       -- NULL = flagged by the automatic word filter
      Reason           VARCHAR(100) NOT NULL,
      Note             VARCHAR(500) NULL,
      Status           ENUM('Open','Removed','Dismissed') NOT NULL DEFAULT 'Open',
      Created_at       DATETIME DEFAULT CURRENT_TIMESTAMP,
      Handled_by       INT NULL,
      Handled_at       DATETIME NULL,
      FOREIGN KEY (Message_id) REFERENCES Message(Message_id) ON DELETE CASCADE
    )`);
  console.log('  + Message_Report table ready');
  await db.query(`
    CREATE TABLE IF NOT EXISTS Account_Action (
      Action_id  INT AUTO_INCREMENT PRIMARY KEY,
      User_id    INT NOT NULL,
      Action     ENUM('Suspended','Banned','Reinstated','Warned') NOT NULL,
      Until      DATETIME NULL,
      Reason     VARCHAR(500) NULL,
      Admin_id   INT NULL,
      Created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (User_id) REFERENCES \`User\`(User_id) ON DELETE CASCADE
    )`);
  console.log('  + Account_Action table ready (history of suspensions and bans)');

  console.log('\nDatabase update finished.\n');
}

main()
  .catch(err => {
    console.error('\nDatabase update FAILED:', err.message, '\n');
    process.exitCode = 1;
  })
  .finally(() => db.end());
