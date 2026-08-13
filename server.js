require("dotenv").config();
const express = require("express");
const session = require("express-session");
const path = require("path");
const { customAlphabet } = require("nanoid");

const { readDB, writeDB } = require("./db");
const zibal = require("./zibal");

const nanoid = customAlphabet("abcdefghijkmnpqrstuvwxyz23456789", 8);

const app = express();

const PORT = process.env.PORT || 3000;
const ADMIN_USERNAME = process.env.ADMIN_USERNAME || "admin";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "changeme";
const SESSION_SECRET = process.env.SESSION_SECRET || "please-change-this-secret";
const ZIBAL_MERCHANT = process.env.ZIBAL_MERCHANT || "zibal"; // "zibal" = sandbox/test merchant
const BASE_URL = (process.env.BASE_URL || "").replace(/\/$/, "");

app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

app.use(
  session({
    secret: SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: { maxAge: 1000 * 60 * 60 * 12 }, // 12h
  })
);

function getBaseUrl(req) {
  if (BASE_URL) return BASE_URL;
  return `${req.protocol}://${req.get("host")}`;
}

function requireAuth(req, res, next) {
  if (req.session && req.session.isAdmin) return next();
  return res.redirect("/admin/login");
}

function toRial(tomanAmount) {
  return Math.round(Number(tomanAmount) * 10);
}

function formatToman(n) {
  return Number(n).toLocaleString("fa-IR");
}
app.locals.formatToman = formatToman;

// ---------- Admin auth ----------

app.get("/admin/login", (req, res) => {
  if (req.session && req.session.isAdmin) return res.redirect("/admin");
  res.render("login", { error: null });
});

app.post("/admin/login", (req, res) => {
  const { username, password } = req.body;
  if (username === ADMIN_USERNAME && password === ADMIN_PASSWORD) {
    req.session.isAdmin = true;
    return res.redirect("/admin");
  }
  res.render("login", { error: "نام کاربری یا رمز عبور اشتباه است." });
});

app.post("/admin/logout", (req, res) => {
  req.session.destroy(() => res.redirect("/admin/login"));
});

// ---------- Admin dashboard ----------

app.get("/admin", requireAuth, (req, res) => {
  const db = readDB();
  const links = [...db.links].sort((a, b) => b.createdAt - a.createdAt);
  const linksWithStats = links.map((l) => {
    const txs = db.transactions.filter((t) => t.linkId === l.id);
    const paid = txs.filter((t) => t.status === "paid");
    return {
      ...l,
      txCount: txs.length,
      paidCount: paid.length,
      paidTotal: paid.reduce((s, t) => s + t.amountToman, 0),
    };
  });
  res.render("dashboard", { links: linksWithStats, baseUrl: getBaseUrl(req) });
});

app.get("/admin/links/new", requireAuth, (req, res) => {
  res.render("new-link", { error: null, form: {} });
});

app.post("/admin/links/new", requireAuth, (req, res) => {
  const { title, description, amount, customSlug } = req.body;

  if (!title || !title.trim()) {
    return res.render("new-link", { error: "عنوان الزامی است.", form: req.body });
  }
  const amountNum = Number(amount);
  if (!amountNum || amountNum < 1000) {
    return res.render("new-link", {
      error: "مبلغ باید حداقل ۱٬۰۰۰ تومان باشد.",
      form: req.body,
    });
  }

  const db = readDB();
  let slug = (customSlug || "").trim().toLowerCase().replace(/[^a-z0-9-]/g, "");
  if (!slug) slug = nanoid();
  if (db.links.some((l) => l.slug === slug)) {
    return res.render("new-link", {
      error: "این آدرس (slug) قبلاً استفاده شده، یک مورد دیگر انتخاب کنید.",
      form: req.body,
    });
  }

  const link = {
    id: nanoid(),
    slug,
    title: title.trim(),
    description: (description || "").trim(),
    amountToman: amountNum,
    active: true,
    createdAt: Date.now(),
  };
  db.links.push(link);
  writeDB(db);
  res.redirect("/admin");
});

app.post("/admin/links/:id/toggle", requireAuth, (req, res) => {
  const db = readDB();
  const link = db.links.find((l) => l.id === req.params.id);
  if (link) {
    link.active = !link.active;
    writeDB(db);
  }
  res.redirect("/admin");
});

app.post("/admin/links/:id/delete", requireAuth, (req, res) => {
  const db = readDB();
  db.links = db.links.filter((l) => l.id !== req.params.id);
  writeDB(db);
  res.redirect("/admin");
});

app.get("/admin/links/:id", requireAuth, (req, res) => {
  const db = readDB();
  const link = db.links.find((l) => l.id === req.params.id);
  if (!link) return res.redirect("/admin");
  const txs = db.transactions
    .filter((t) => t.linkId === link.id)
    .sort((a, b) => b.createdAt - a.createdAt);
  res.render("link-detail", { link, txs, baseUrl: getBaseUrl(req) });
});

// ---------- Public payment page ----------

app.get("/pay/:slug", (req, res) => {
  const db = readDB();
  const link = db.links.find((l) => l.slug === req.params.slug);
  if (!link || !link.active) {
    return res.status(404).render("pay-not-found");
  }
  res.render("pay", { link, error: null });
});

app.post("/pay/:slug/start", async (req, res) => {
  const db = readDB();
  const link = db.links.find((l) => l.slug === req.params.slug);
  if (!link || !link.active) {
    return res.status(404).render("pay-not-found");
  }

  const orderId = nanoid();
  const callbackUrl = `${getBaseUrl(req)}/callback/${link.slug}`;

  try {
    const result = await zibal.requestPayment({
      merchant: ZIBAL_MERCHANT,
      amount: toRial(link.amountToman),
      callbackUrl,
      description: link.title,
      orderId,
    });

    if (result.result !== 100) {
      return res.render("pay", {
        link,
        error: `درخواست پرداخت ناموفق بود: ${result.message || "خطای نامشخص"} (کد ${result.result})`,
      });
    }

    db.transactions.push({
      id: nanoid(),
      linkId: link.id,
      slug: link.slug,
      trackId: result.trackId,
      orderId,
      amountToman: link.amountToman,
      status: "pending",
      refNumber: null,
      paidAt: null,
      createdAt: Date.now(),
    });
    writeDB(db);

    return res.redirect(zibal.startUrl(result.trackId));
  } catch (err) {
    console.error("Zibal request error:", err);
    return res.render("pay", {
      link,
      error: "ارتباط با درگاه پرداخت برقرار نشد. لطفاً دوباره تلاش کنید.",
    });
  }
});

// ---------- Zibal callback ----------

app.get("/callback/:slug", async (req, res) => {
  const db = readDB();
  const link = db.links.find((l) => l.slug === req.params.slug);
  const { trackId, success, status, orderId } = req.query;

  if (!link || !trackId) {
    return res.status(400).render("result", {
      ok: false,
      message: "اطلاعات بازگشتی از درگاه ناقص است.",
      link: link || null,
    });
  }

  const tx = db.transactions.find(
    (t) => String(t.trackId) === String(trackId) && t.linkId === link.id
  );

  // اگر کاربر از همان مرحله request موفق نبوده (success=0) نیازی به verify نیست
  if (String(success) === "0") {
    if (tx) {
      tx.status = "failed";
      writeDB(db);
    }
    return res.render("result", {
      ok: false,
      message: "پرداخت توسط شما لغو شد یا ناموفق بود.",
      link,
    });
  }

  try {
    const verifyResult = await zibal.verifyPayment({
      merchant: ZIBAL_MERCHANT,
      trackId,
    });

    // result === 100 یعنی تایید موفق. result === 201 یعنی قبلاً وریفای شده.
    const isPaid = verifyResult.result === 100 || verifyResult.result === 201;

    if (tx) {
      tx.status = isPaid ? "paid" : "failed";
      tx.refNumber = verifyResult.refNumber || tx.refNumber;
      tx.paidAt = isPaid ? Date.now() : tx.paidAt;
      tx.rawResult = verifyResult;
      writeDB(db);
    }

    if (isPaid) {
      return res.render("result", {
        ok: true,
        message: "پرداخت با موفقیت انجام شد.",
        refNumber: verifyResult.refNumber,
        link,
      });
    }

    return res.render("result", {
      ok: false,
      message: `تایید پرداخت ناموفق بود: ${verifyResult.message || ""}`,
      link,
    });
  } catch (err) {
    console.error("Zibal verify error:", err);
    return res.render("result", {
      ok: false,
      message: "خطا در ارتباط با درگاه برای تایید پرداخت.",
      link,
    });
  }
});

// ---------- Root ----------

app.get("/", (req, res) => {
  res.redirect("/admin");
});

app.use((req, res) => {
  res.status(404).send("صفحه پیدا نشد.");
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
