const crypto = require("crypto");

const APP_PACKAGE_NAME = "com.aistudio.mobileclinic.vkrx";
const SUPER_ADMIN_UID = "BvEkvbzr8VbSA4zUhMgFG3buNxj1";
const SUPER_ADMIN_EMAILS = new Set(["schoolboyswatch@gmail.com", "b2kjaz11@gmail.com"]);
const ANCHOR_TIMESTAMP = 1735689600000; // Jan 1, 2025 00:00:00 UTC
const CYCLE_DURATION_MS = 45 * 24 * 60 * 60 * 1000;

/**
 * Authoritative 5-pack Google Play & Razorpay Catalog (Fix 1).
 * Legacy IDs (pack_100, pack_250, pack_400, pack_500, pack_600, pack_1500) are rejected.
 */
const COIN_PACKAGES = {
  pack_100_49: { id: "pack_100_49", name: "Starter Pack", coins: 100, priceInr: 49, amountPaise: 4900 },
  pack_250_99: { id: "pack_250_99", name: "Value Pack", coins: 250, priceInr: 99, amountPaise: 9900 },
  pack_500_199: { id: "pack_500_199", name: "Growth Pack", coins: 500, priceInr: 199, amountPaise: 19900 },
  pack_1000_399: { id: "pack_1000_399", name: "Power Pack", coins: 1000, priceInr: 399, amountPaise: 39900 },
  pack_2500_699: { id: "pack_2500_699", name: "Mega VIP Pack", coins: 2500, priceInr: 699, amountPaise: 69900 }
};

const DEFAULT_MEMBERSHIP_CONFIG = {
  isEnabled: true,
  plans: {
    membership_7_days: { id: "membership_7_days", title: "7 Days VIP Membership", priceCoins: 399, durationDays: 7 },
    membership_1_month: { id: "membership_1_month", title: "30 Days VIP Membership", priceCoins: 799, durationDays: 30 },
    membership_90_days: { id: "membership_90_days", title: "90 Days VIP Membership", priceCoins: 1499, durationDays: 90 },
    membership_180_days: { id: "membership_180_days", title: "180 Days VIP Membership", priceCoins: 2499, durationDays: 180 },
    membership_365_days: { id: "membership_365_days", title: "365 Days VIP Membership", priceCoins: 3999, durationDays: 365 }
  }
};

const DEFAULT_PROMOTION_PLANS = {
  plan_daily: { id: "plan_daily", name: "Daily Boost", durationDays: 1, priceCoins: 50, isEnabled: true },
  plan_weekly: { id: "plan_weekly", name: "Weekly Spotlight", durationDays: 7, priceCoins: 200, isEnabled: true },
  plan_monthly: { id: "plan_monthly", name: "Monthly VIP Elite", durationDays: 30, priceCoins: 600, isEnabled: true }
};

const DEFAULT_REFERRAL_CONFIG = {
  normalRewardCoins: 100,
  promoRewardCoins: 1000,
  isPromoActive: false,
  promoStartDate: "",
  promoEndDate: "",
  dailyReferralLimit: 10,
  maxReferralsPerUser: 50
};

function calculateCustomCoinPriceInr(coins) {
  const qty = Number(coins);
  if (!Number.isInteger(qty) || qty < 50 || qty > 10000) {
    return null;
  }
  let rate = 0.49;
  if (qty >= 1500) rate = 0.27;
  else if (qty >= 600) rate = 0.33;
  else if (qty >= 400) rate = 0.37;
  else if (qty >= 250) rate = 0.40;
  return Math.max(25, Math.round(qty * rate));
}

function getReferralCodeForUid(uid) {
  if (!uid || typeof uid !== "string") return "";
  const clean = uid.replace(/[^a-zA-Z0-9]/g, "").slice(0, 6).toUpperCase();
  if (clean.length < 4) {
    let hash = 0;
    for (let i = 0; i < uid.length; i++) {
      hash = ((hash << 5) - hash + uid.charCodeAt(i)) | 0;
    }
    return `MS-SHOP${Math.abs(hash % 10000)}`;
  }
  return `MS-${clean}`;
}

function isInvalidPlaceholderUid(uid) {
  return !uid || typeof uid !== "string" || !uid.trim() || uid === "default_user" || uid === "mc_user_default";
}

/**
 * Computes period keys (IST +05:30 calendar alignment) matching LeaderboardCycleManager.
 */
function getPeriodKeys(now = Date.now()) {
  const istOffsetMs = 330 * 60 * 1000;
  const istDate = new Date(now + istOffsetMs);
  const yyyy = istDate.getUTCFullYear();
  const mm = String(istDate.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(istDate.getUTCDate()).padStart(2, "0");
  const dayKey = `${yyyy}-${mm}-${dd}`;
  const monthKey = `${yyyy}-${mm}`;

  // ISO week calculation
  const temp = new Date(Date.UTC(yyyy, istDate.getUTCMonth(), istDate.getUTCDate()));
  const dayNum = temp.getUTCDay() || 7;
  temp.setUTCDate(temp.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(temp.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((temp - yearStart) / 86400000) + 1) / 7);
  const weekKey = `${temp.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;

  const effectiveNow = Math.max(now, ANCHOR_TIMESTAMP);
  const cycleIndex = Math.floor((effectiveNow - ANCHOR_TIMESTAMP) / CYCLE_DURATION_MS);
  const seasonId = `cycle_${cycleIndex + 1}`;

  return { dayKey, weekKey, monthKey, seasonId };
}

function getKolkataDayKey(now = Date.now()) {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).format(new Date(now));
  } catch (_) {
    return getPeriodKeys(now).dayKey;
  }
}

function buildLeaderboardCoinUpdates(lbSnap, uid, coinsToAdd, now, displayName = "") {
  const keys = getPeriodKeys(now);
  const data = lbSnap && lbSnap.exists ? (lbSnap.data() || {}) : {};
  const prevDay = data.dailyKey === keys.dayKey ? Number(data.dailyCoins || 0) : 0;
  const prevWeek = data.weeklyKey === keys.weekKey ? Number(data.weeklyCoins || 0) : 0;
  const prevMonth = data.monthlyKey === keys.monthKey ? Number(data.monthlyCoins || 0) : 0;
  const prevSeason = (data.currentCycleId === keys.seasonId || data.seasonId === keys.seasonId)
    ? Math.max(Number(data.seasonCoins || 0), Number(data.cycleQualifyingCoins || 0))
    : 0;
  const prevAllTime = Math.max(Number(data.allTimeCoins || 0), Number(data.cycleQualifyingCoins || 0));

  const newSeason = prevSeason + coinsToAdd;
  const updates = {
    uid,
    dailyCoins: prevDay + coinsToAdd,
    dailyKey: keys.dayKey,
    weeklyCoins: prevWeek + coinsToAdd,
    weeklyKey: keys.weekKey,
    monthlyCoins: prevMonth + coinsToAdd,
    monthlyKey: keys.monthKey,
    seasonCoins: newSeason,
    cycleQualifyingCoins: newSeason,
    seasonId: keys.seasonId,
    currentCycleId: keys.seasonId,
    allTimeCoins: prevAllTime + coinsToAdd,
    updatedAt: now,
    updatedAtMs: now
  };
  if (data.isPublic === undefined) {
    updates.isPublic = true;
  }
  if (displayName && !data.displayName) {
    updates.displayName = displayName;
  }
  return updates;
}

/**
 * Strict Firebase Auth Bearer token authentication (Fix 2 & Fix 7).
 * Never falls back to req.body.uid! Rejects mismatched body uid with 403.
 */
async function authenticateCaller(req, adminAuth, requestedUid = null) {
  const authHeader = (req.headers && (req.headers.authorization || req.headers.Authorization)) || "";
  if (!authHeader || typeof authHeader !== "string" || !authHeader.startsWith("Bearer ")) {
    const err = new Error("Firebase authentication required (Bearer token missing)");
    err.statusCode = 401;
    throw err;
  }
  const idToken = authHeader.slice(7).trim();
  if (!idToken) {
    const err = new Error("Firebase authentication required (Empty Bearer token)");
    err.statusCode = 401;
    throw err;
  }

  let decoded;
  try {
    decoded = await adminAuth.verifyIdToken(idToken);
  } catch (e) {
    const err = new Error("Unauthorized: Invalid or expired Firebase ID token");
    err.statusCode = 401;
    throw err;
  }

  const callerUid = decoded && decoded.uid;
  if (isInvalidPlaceholderUid(callerUid)) {
    const err = new Error("Authenticated Firebase user required");
    err.statusCode = 401;
    throw err;
  }

  if (requestedUid && typeof requestedUid === "string" && requestedUid.trim() && requestedUid.trim() !== callerUid) {
    const err = new Error("Forbidden: UID mismatch between authenticated token and request body");
    err.statusCode = 403;
    throw err;
  }

  return decoded;
}

async function resolveAuthoritativePackage(db, { packageId, customCoins }) {
  if (customCoins !== undefined && customCoins !== null && Number(customCoins) > 0) {
    const qty = Number(customCoins);
    const calcInr = calculateCustomCoinPriceInr(qty);
    if (calcInr === null) {
      const err = new Error("Invalid customCoins quantity (allowed integer range: 50 to 10000)");
      err.statusCode = 400;
      throw err;
    }
    return {
      id: `custom_${qty}`,
      name: `Custom Pack (${qty} Coins)`,
      coins: qty,
      priceInr: calcInr,
      amountPaise: calcInr * 100
    };
  }

  if (!packageId || !COIN_PACKAGES[packageId]) {
    const err = new Error(`Invalid or unsupported coin package ID: ${packageId || "missing"}`);
    err.statusCode = 400;
    throw err;
  }

  const basePack = COIN_PACKAGES[packageId];
  // Optionally allow Admin-edited pricing for the 5 authoritative SKUs only
  try {
    if (db) {
      const remoteDoc = await db.collection("app_remote_settings").doc("coin_packages").get();
      if (remoteDoc && remoteDoc.exists) {
        const list = remoteDoc.data()?.packages;
        if (Array.isArray(list)) {
          const match = list.find((item) => item && item.id === packageId && item.isEnabled !== false);
          if (match && Number(match.coins) > 0 && Number(match.priceInr) >= 1) {
            const coins = Math.round(Number(match.coins));
            const priceInr = Math.round(Number(match.priceInr));
            return {
              id: basePack.id,
              name: match.name || basePack.name,
              coins,
              priceInr,
              amountPaise: priceInr * 100
            };
          }
        }
      }
    }
  } catch (_) {
    // Use authoritative static catalog if remote lookup unavailable
  }

  return { ...basePack };
}

function createHandlers(deps) {
  const {
    db,
    auth,
    fieldValue,
    getRazorpay, // () => { client, keyId, keySecret }
    getImeiCheckApiKey, // () => string
    verifyGooglePlayPurchaseToken, // async (pkg, productId, token) => { ok/verified, status, data, orderId, error }
    consumeGooglePlayPurchaseToken, // async (pkg, productId, token) => boolean
    reportExternalTransactionToGooglePlay, // async (pkg, extToken, orderId, amountPaise) => result
    packageName = APP_PACKAGE_NAME
  } = deps;

  const serverTs = () => (fieldValue && typeof fieldValue.serverTimestamp === "function"
    ? fieldValue.serverTimestamp()
    : Date.now());
  const incrementVal = (n) => (fieldValue && typeof fieldValue.increment === "function"
    ? fieldValue.increment(n)
    : n);
  const arrayUnionVal = (v) => (fieldValue && typeof fieldValue.arrayUnion === "function"
    ? fieldValue.arrayUnion(v)
    : [v]);
  const arrayRemoveVal = (v) => (fieldValue && typeof fieldValue.arrayRemove === "function"
    ? fieldValue.arrayRemove(v)
    : []);

  async function createRazorpayOrder(req, res) {
    try {
      const body = req.body || {};
      const caller = await authenticateCaller(req, auth, body.uid);
      const callerUid = caller.uid;

      const { packageId, customCoins, externalTransactionToken, billingChoice } = body;
      const pack = await resolveAuthoritativePackage(db, { packageId, customCoins });

      // Detect client price tampering if caller supplied an amountPaise/amount that diverges from authoritative price
      const rawClientPaise = body.amountPaise !== undefined ? body.amountPaise : body.amount;
      if (rawClientPaise !== undefined && rawClientPaise !== null) {
        const clientPaiseNum = Number(rawClientPaise);
        if (!Number.isFinite(clientPaiseNum) || Math.round(clientPaiseNum) !== pack.amountPaise) {
          return res.status(400).json({
            success: false,
            error: `Amount tampering rejected: expected ${pack.amountPaise} paise for ${pack.id}, received ${rawClientPaise}`
          });
        }
      }

      const { client, keyId } = getRazorpay();
      const receipt = `rcpt_${callerUid.slice(0, 6)}_${Date.now()}`;
      const order = await client.orders.create({
        amount: pack.amountPaise,
        currency: "INR",
        receipt,
        notes: {
          uid: callerUid,
          packageId: pack.id,
          coins: String(pack.coins),
          packageName: pack.name,
          app: "MS Shop Manager",
          externalTransactionToken: externalTransactionToken || ""
        }
      });

      await db.collection("razorpay_orders").doc(order.id).set({
        orderId: order.id,
        receipt,
        uid: callerUid,
        packageId: pack.id,
        packageName: pack.name,
        coins: pack.coins,
        amountInr: pack.priceInr,
        amountPaise: pack.amountPaise,
        currency: "INR",
        status: "created",
        externalTransactionToken: externalTransactionToken || null,
        billingChoice: billingChoice || (externalTransactionToken ? "ALTERNATIVE_BILLING" : "DIRECT"),
        createdAt: serverTs()
      });

      return res.status(200).json({
        success: true,
        orderId: order.id,
        id: order.id,
        amount: order.amount || pack.amountPaise,
        amountPaise: order.amount || pack.amountPaise,
        amountInr: pack.priceInr,
        currency: order.currency || "INR",
        keyId,
        packageName: pack.name,
        coins: pack.coins
      });
    } catch (err) {
      const code = err.statusCode || 500;
      return res.status(code).json({
        success: false,
        error: err.message || "Failed to create Razorpay order"
      });
    }
  }

  async function verifyRazorpayPayment(req, res) {
    try {
      const body = req.body || {};
      const caller = await authenticateCaller(req, auth, body.uid);
      const callerUid = caller.uid;

      const orderId = body.orderId || body.razorpay_order_id;
      const paymentId = body.paymentId || body.razorpay_payment_id;
      const signature = body.signature || body.razorpay_signature;
      const reqToken = body.externalTransactionToken;
      const reqChoice = body.billingChoice;

      if (!orderId || !paymentId || !signature) {
        return res.status(400).json({
          success: false,
          verified: false,
          error: "Missing required verification fields (orderId, paymentId, signature)"
        });
      }

      const { keySecret } = getRazorpay();
      const expected = crypto
        .createHmac("sha256", keySecret)
        .update(`${orderId}|${paymentId}`)
        .digest("hex");

      const sigStr = String(signature);
      const bufExpected = Buffer.from(expected, "utf8");
      const bufActual = Buffer.from(sigStr, "utf8");

      if (bufExpected.length !== bufActual.length || !crypto.timingSafeEqual(bufExpected, bufActual)) {
        await db.collection("razorpay_transactions").doc(paymentId).set({
          paymentId,
          orderId,
          uid: callerUid,
          status: "signature_failed",
          timestamp: serverTs()
        }, { merge: true });
        return res.status(400).json({
          success: false,
          verified: false,
          error: "Cryptographic signature verification failed. Coins have not been credited."
        });
      }

      let orderData = null;
      const result = await db.runTransaction(async (transaction) => {
        const orderRef = db.collection("razorpay_orders").doc(orderId);
        const userRef = db.collection("users").doc(callerUid);
        const walletRef = db.collection("coin_wallets").doc(callerUid);
        const memberRef = db.collection("registered_members").doc(callerUid);
        const lbRef = db.collection("leaderboard").doc(callerUid);
        const userTxRef = userRef.collection("coin_transactions").doc(paymentId);
        const globalTxRef = db.collection("coin_transactions").doc(paymentId);
        const auditRef = db.collection("razorpay_transactions").doc(paymentId);

        const orderDoc = await transaction.get(orderRef);
        if (!orderDoc.exists) {
          const e = new Error(`Order ${orderId} not found in database`);
          e.statusCode = 404;
          throw e;
        }
        orderData = orderDoc.data();

        if (orderData.uid && orderData.uid !== callerUid) {
          const e = new Error("Forbidden: Order belongs to a different account");
          e.statusCode = 403;
          throw e;
        }

        const existingAudit = await transaction.get(auditRef);
        if (existingAudit.exists && existingAudit.data()?.status === "SUCCESS") {
          const prevData = existingAudit.data();
          if (prevData.uid && prevData.uid !== callerUid) {
            const e = new Error("Payment ID already credited to another account");
            e.statusCode = 409;
            throw e;
          }
          if (prevData.orderId && prevData.orderId !== orderId) {
            const e = new Error("Payment ID already used for another order");
            e.statusCode = 409;
            throw e;
          }
        }

        if (orderData.status === "verified") {
          const userDoc = await transaction.get(userRef);
          const currentBalance = userDoc.exists ? Number(userDoc.data().coinBalance || 0) : 0;
          return {
            alreadyVerified: true,
            coinsCredited: 0,
            newBalance: currentBalance,
            packageName: orderData.packageName,
            externalTransactionToken: orderData.externalTransactionToken || null
          };
        }

        const coinsToAdd = Number(orderData.coins || 0);
        const userDoc = await transaction.get(userRef);
        const lbDoc = await transaction.get(lbRef);
        const currentCoins = userDoc.exists ? Number(userDoc.data().coinBalance || 0) : 0;
        const updatedBalance = currentCoins + coinsToAdd;
        const now = Date.now();

        const finalToken = reqToken || orderData.externalTransactionToken || null;
        const finalChoice = reqChoice || orderData.billingChoice || (finalToken ? "ALTERNATIVE_BILLING" : "DIRECT");

        transaction.update(orderRef, {
          status: "verified",
          paymentId,
          signature: sigStr,
          externalTransactionToken: finalToken,
          billingChoice: finalChoice,
          verifiedAt: serverTs()
        });

        transaction.set(userRef, {
          coinBalance: updatedBalance,
          coins: updatedBalance,
          lastWalletSync: now
        }, { merge: true });

        transaction.set(walletRef, {
          uid: callerUid,
          balance: updatedBalance,
          coinBalance: updatedBalance,
          updatedAt: now
        }, { merge: true });

        transaction.set(memberRef, {
          coinBalance: updatedBalance,
          coins: updatedBalance,
          lastWalletSync: now
        }, { merge: true });

        const displayName = (userDoc.exists && (userDoc.data().displayName || userDoc.data().name)) || caller.name || "";
        transaction.set(lbRef, buildLeaderboardCoinUpdates(lbDoc, callerUid, coinsToAdd, now, displayName), { merge: true });

        const txPayload = {
          id: paymentId,
          uid: callerUid,
          amount: coinsToAdd,
          type: "CREDIT",
          reason: `Purchased ${orderData.packageName} (₹${orderData.amountInr}) via Razorpay`,
          gateway: "RAZORPAY",
          orderId,
          paymentId,
          status: "SUCCESS",
          balanceAfter: updatedBalance,
          externalTransactionToken: finalToken,
          billingChoice: finalChoice,
          timestamp: now
        };

        transaction.set(userTxRef, txPayload);
        transaction.set(globalTxRef, txPayload);
        transaction.set(auditRef, {
          ...txPayload,
          serverVerifiedAt: serverTs()
        });

        const userEmail = (userDoc.exists && userDoc.data().email) || caller.email || "";
        const notifId = `notif_rzp_${paymentId}`;
        transaction.set(db.collection("admin_purchase_notifications").doc(notifId), {
          id: notifId,
          uid: callerUid,
          userUid: callerUid,
          userDisplayName: displayName || "Store Owner",
          userEmail,
          itemId: orderData.packageId || "coin_pack",
          itemName: orderData.packageName || "Coin Pack",
          amountCoins: coinsToAdd,
          amountInr: Number(orderData.amountInr || 0),
          paymentMethod: "RAZORPAY",
          durationText: "Instant Credit",
          purchaseTimestamp: now,
          activationTimestamp: now,
          expiryTimestamp: 0,
          status: "Active",
          isRead: false
        }, { merge: true });

        return {
          alreadyVerified: false,
          coinsCredited: coinsToAdd,
          newBalance: updatedBalance,
          packageName: orderData.packageName,
          externalTransactionToken: finalToken
        };
      });

      const activeToken = result.externalTransactionToken || reqToken;
      if (!result.alreadyVerified && activeToken && typeof reportExternalTransactionToGooglePlay === "function") {
        reportExternalTransactionToGooglePlay(
          packageName,
          activeToken,
          orderId,
          orderData?.amountPaise || 4900
        ).then(async (reportRes) => {
          await db.collection("razorpay_transactions").doc(paymentId).set({
            googlePlayReportStatus: reportRes?.success ? "REPORTED" : "REPORT_FAILED",
            googlePlayReportDetails: reportRes || {},
            googlePlayReportAt: serverTs()
          }, { merge: true });
        }).catch(() => {});
      }

      return res.status(200).json({
        success: true,
        verified: true,
        orderId,
        paymentId,
        coinsCredited: result.coinsCredited,
        newBalance: result.newBalance,
        packageName: result.packageName,
        alreadyVerified: result.alreadyVerified
      });
    } catch (err) {
      const code = err.statusCode || 500;
      return res.status(code).json({
        success: false,
        verified: false,
        error: err.message || "Payment verification failed"
      });
    }
  }

  async function verifyGooglePlayPurchase(req, res) {
    try {
      const body = req.body || {};
      const caller = await authenticateCaller(req, auth, body.uid);
      const callerUid = caller.uid;

      const purchaseToken = body.purchaseToken;
      const productId = body.productId || body.packageId;
      const reqOrderId = body.orderId;

      if (!purchaseToken || !productId || !COIN_PACKAGES[productId]) {
        return res.status(400).json({
          success: false,
          verified: false,
          error: `Invalid purchase details or unsupported product ID: ${productId || "missing"}`
        });
      }

      const pack = COIN_PACKAGES[productId];
      const tokenHash = crypto.createHash("sha256").update(String(purchaseToken)).digest("hex");
      const purchaseRef = db.collection("google_play_purchases").doc(tokenHash);

      // 1. Pre-check replay / cross-account ownership
      const existingDoc = await purchaseRef.get();
      if (existingDoc.exists && existingDoc.data()?.status === "verified") {
        const existingData = existingDoc.data();
        if (existingData.uid && existingData.uid !== callerUid) {
          return res.status(409).json({
            success: false,
            verified: false,
            error: "Purchase token already belongs to another account"
          });
        }
        const userDoc = await db.collection("users").doc(callerUid).get();
        const currentBalance = userDoc.exists ? Number(userDoc.data().coinBalance || 0) : 0;
        return res.status(200).json({
          success: true,
          verified: true,
          alreadyVerified: true,
          productId,
          coinsCredited: 0,
          newBalance: currentBalance,
          orderId: existingData.orderId || reqOrderId,
          packageName: pack.name
        });
      }

      // 2. Verify purchase token against Google Play Developer API
      const playRes = await verifyGooglePlayPurchaseToken(packageName, productId, purchaseToken);
      const isOk = Boolean(playRes && (playRes.verified || playRes.ok));
      const purchaseData = playRes?.data || {};
      const purchaseState = playRes?.purchaseState !== undefined ? playRes.purchaseState : purchaseData.purchaseState;

      if (!isOk || purchaseState !== 0) {
        await purchaseRef.set({
          tokenDocId: tokenHash,
          purchaseTokenPrefix: String(purchaseToken).slice(0, 16),
          productId: pack.id,
          uid: callerUid,
          status: "verification_rejected",
          error: playRes?.error || `Purchase state invalid (${purchaseState})`,
          timestamp: serverTs()
        }, { merge: true });
        return res.status(400).json({
          success: false,
          verified: false,
          error: playRes?.error || "Google Play purchase verification rejected"
        });
      }

      const verifiedOrderId = playRes.orderId || purchaseData.orderId || reqOrderId || `GPA.${Date.now()}`;

      // 3. Atomic Firestore credit transaction
      const txResult = await db.runTransaction(async (transaction) => {
        const pDoc = await transaction.get(purchaseRef);
        if (pDoc.exists && pDoc.data()?.status === "verified") {
          const pData = pDoc.data();
          if (pData.uid && pData.uid !== callerUid) {
            const e = new Error("Purchase token already belongs to another account");
            e.statusCode = 409;
            throw e;
          }
          const uDoc = await transaction.get(db.collection("users").doc(callerUid));
          const curBal = uDoc.exists ? Number(uDoc.data().coinBalance || 0) : 0;
          return { alreadyVerified: true, coinsCredited: 0, newBalance: curBal };
        }

        const userRef = db.collection("users").doc(callerUid);
        const walletRef = db.collection("coin_wallets").doc(callerUid);
        const memberRef = db.collection("registered_members").doc(callerUid);
        const lbRef = db.collection("leaderboard").doc(callerUid);

        const userDoc = await transaction.get(userRef);
        const lbDoc = await transaction.get(lbRef);
        const currentCoins = userDoc.exists ? Number(userDoc.data().coinBalance || 0) : 0;
        const updatedBalance = currentCoins + pack.coins;
        const now = Date.now();

        transaction.set(purchaseRef, {
          tokenDocId: tokenHash,
          orderId: verifiedOrderId,
          productId: pack.id,
          packageName: pack.name,
          coins: pack.coins,
          amountInr: pack.priceInr,
          uid: callerUid,
          status: "verified",
          playPurchaseData: purchaseData,
          verifiedAt: serverTs()
        });

        transaction.set(userRef, {
          coinBalance: updatedBalance,
          coins: updatedBalance,
          lastWalletSync: now
        }, { merge: true });

        transaction.set(walletRef, {
          uid: callerUid,
          balance: updatedBalance,
          coinBalance: updatedBalance,
          updatedAt: now
        }, { merge: true });

        transaction.set(memberRef, {
          coinBalance: updatedBalance,
          coins: updatedBalance,
          lastWalletSync: now
        }, { merge: true });

        const displayName = (userDoc.exists && (userDoc.data().displayName || userDoc.data().name)) || caller.name || "";
        transaction.set(lbRef, buildLeaderboardCoinUpdates(lbDoc, callerUid, pack.coins, now, displayName), { merge: true });

        const txPayload = {
          id: verifiedOrderId,
          uid: callerUid,
          amount: pack.coins,
          type: "CREDIT",
          reason: `Purchased ${pack.name} (₹${pack.priceInr}) via Google Play`,
          gateway: "GOOGLE_PLAY",
          orderId: verifiedOrderId,
          productId: pack.id,
          purchaseTokenHash: tokenHash,
          status: "SUCCESS",
          balanceAfter: updatedBalance,
          timestamp: now
        };

        transaction.set(userRef.collection("coin_transactions").doc(verifiedOrderId), txPayload);
        transaction.set(db.collection("coin_transactions").doc(verifiedOrderId), txPayload);
        transaction.set(db.collection("google_play_transactions").doc(tokenHash), {
          ...txPayload,
          serverVerifiedAt: serverTs()
        });

        const userEmail = (userDoc.exists && userDoc.data().email) || caller.email || "";
        const notifId = `notif_play_${tokenHash.slice(0, 16)}`;
        transaction.set(db.collection("admin_purchase_notifications").doc(notifId), {
          id: notifId,
          uid: callerUid,
          userUid: callerUid,
          userDisplayName: displayName || "Store Owner",
          userEmail,
          itemId: pack.id,
          itemName: pack.name,
          amountCoins: pack.coins,
          amountInr: pack.priceInr,
          paymentMethod: "GOOGLE_PLAY",
          durationText: "Instant Credit",
          purchaseTimestamp: now,
          activationTimestamp: now,
          expiryTimestamp: 0,
          status: "Active",
          isRead: false
        }, { merge: true });

        return {
          alreadyVerified: false,
          coinsCredited: pack.coins,
          newBalance: updatedBalance
        };
      });

      if (!txResult.alreadyVerified && typeof consumeGooglePlayPurchaseToken === "function") {
        await consumeGooglePlayPurchaseToken(packageName, pack.id, purchaseToken);
      }

      return res.status(200).json({
        success: true,
        verified: true,
        alreadyVerified: txResult.alreadyVerified,
        productId: pack.id,
        orderId: verifiedOrderId,
        packageName: pack.name,
        coinsCredited: txResult.coinsCredited,
        newBalance: txResult.newBalance
      });
    } catch (err) {
      const code = err.statusCode || 500;
      return res.status(code).json({
        success: false,
        verified: false,
        error: err.message || "Google Play purchase verification failed"
      });
    }
  }

  async function reportExternalTransactionStart(req, res) {
    try {
      const body = req.body || {};
      const caller = await authenticateCaller(req, auth, body.uid);
      const { externalTransactionToken, packageId } = body;
      if (!externalTransactionToken) {
        return res.status(400).json({ success: false, error: "externalTransactionToken is required" });
      }
      const pack = COIN_PACKAGES[packageId] || COIN_PACKAGES.pack_100_49;
      const tokenDocId = crypto.createHash("sha256").update(String(externalTransactionToken)).digest("hex");
      await db.collection("google_play_external_transactions").doc(tokenDocId).set({
        tokenDocId,
        externalTransactionToken,
        packageId: pack.id,
        coins: pack.coins,
        amountInr: pack.priceInr,
        uid: caller.uid,
        status: "INITIATED",
        initiatedAt: serverTs()
      }, { merge: true });
      return res.status(200).json({ success: true, message: "External transaction initiation recorded" });
    } catch (err) {
      return res.status(err.statusCode || 500).json({ success: false, error: err.message });
    }
  }

  /**
   * Registers the signed-in user's own referral code index server-side (`referrals/code_{CODE}`).
   */
  async function registerReferralCode(req, res) {
    try {
      const body = req.body || {};
      const caller = await authenticateCaller(req, auth, body.uid);
      const callerUid = caller.uid;
      const code = getReferralCodeForUid(callerUid);

      await db.collection("referrals").doc(`code_${code}`).set({
        code,
        uid: callerUid,
        referrerUid: callerUid,
        updatedAt: Date.now()
      }, { merge: true });

      await db.collection("users").doc(callerUid).set({
        referralCode: code
      }, { merge: true });

      return res.status(200).json({ success: true, referralCode: code, uid: callerUid });
    } catch (err) {
      return res.status(err.statusCode || 500).json({ success: false, error: err.message });
    }
  }

  /**
   * Resolves referrer UID by code across `referrals`, `users`, and `registered_members`.
   */
  async function resolveReferrerUidByCode(code) {
    // 1. Direct index lookup
    const codeDoc = await db.collection("referrals").doc(`code_${code}`).get();
    if (codeDoc.exists) {
      const uid = codeDoc.data()?.referrerUid || codeDoc.data()?.uid;
      if (!isInvalidPlaceholderUid(uid)) return uid;
    }

    // 2. Indexed field lookup on users
    if (typeof db.collection("users").where === "function") {
      try {
        const snap = await db.collection("users").where("referralCode", "==", code).limit(1).get();
        if (snap && !snap.empty) {
          return snap.docs[0].id;
        }
      } catch (_) {}
    }

    // 3. Deterministic scan across existing users/registered_members if user never registered code index yet
    for (const colName of ["users", "registered_members"]) {
      try {
        const colRef = db.collection(colName);
        const snap = typeof colRef.limit === "function" ? await colRef.limit(500).get() : await colRef.get();
        if (snap && Array.isArray(snap.docs)) {
          for (const doc of snap.docs) {
            const candidateUid = doc.data()?.uid || doc.id;
            if (!isInvalidPlaceholderUid(candidateUid) && getReferralCodeForUid(candidateUid) === code) {
              // Backfill index server-side
              await db.collection("referrals").doc(`code_${code}`).set({
                code,
                uid: candidateUid,
                referrerUid: candidateUid,
                backfilledAt: Date.now()
              }, { merge: true });
              return candidateUid;
            }
          }
        }
      } catch (_) {}
    }
    return null;
  }

  /**
   * FIX 4: Atomic dual-reward referral redemption enforcing daily & lifetime limits.
   */
  async function redeemReferral(req, res) {
    try {
      const body = req.body || {};
      const caller = await authenticateCaller(req, auth, body.uid);
      const referredUid = caller.uid;

      const cleanCode = String(body.referralCode || body.code || "").trim().toUpperCase();
      if (!cleanCode) {
        return res.status(400).json({ success: false, error: "Please enter a referral code." });
      }
      if (!/^MS-[A-Z0-9]{4,}$/.test(cleanCode)) {
        return res.status(400).json({ success: false, error: "Invalid referral code format. Format should be MS-XXXXXX." });
      }

      const myOwnCode = getReferralCodeForUid(referredUid);
      if (cleanCode === myOwnCode) {
        return res.status(400).json({ success: false, error: "You cannot use your own referral code." });
      }

      const referrerUid = await resolveReferrerUidByCode(cleanCode);
      if (!referrerUid) {
        return res.status(404).json({ success: false, error: `Referral code '${cleanCode}' was not found.` });
      }
      if (referrerUid === referredUid) {
        return res.status(400).json({ success: false, error: "You cannot use your own referral code." });
      }

      // Load referral config
      let cfg = { ...DEFAULT_REFERRAL_CONFIG };
      try {
        const cfgDoc = await db.collection("admin_settings").doc("referral_config").get();
        if (cfgDoc.exists) {
          const d = cfgDoc.data() || {};
          cfg = {
            normalRewardCoins: Number(d.normalRewardCoins ?? cfg.normalRewardCoins),
            promoRewardCoins: Number(d.promoRewardCoins ?? cfg.promoRewardCoins),
            isPromoActive: Boolean(d.isPromoActive),
            promoStartDate: String(d.promoStartDate || ""),
            promoEndDate: String(d.promoEndDate || ""),
            dailyReferralLimit: Math.max(1, Number(d.dailyReferralLimit ?? cfg.dailyReferralLimit)),
            maxReferralsPerUser: Math.max(1, Number(d.maxReferralsPerUser ?? cfg.maxReferralsPerUser))
          };
        }
      } catch (_) {}

      const now = Date.now();
      const { dayKey } = getPeriodKeys(now);

      let promoActiveNow = cfg.isPromoActive;
      if (promoActiveNow && cfg.promoStartDate && dayKey < cfg.promoStartDate) promoActiveNow = false;
      if (promoActiveNow && cfg.promoEndDate && dayKey > cfg.promoEndDate) promoActiveNow = false;
      const rewardCoins = Math.max(1, promoActiveNow ? cfg.promoRewardCoins : cfg.normalRewardCoins);

      const outcome = await db.runTransaction(async (transaction) => {
        const referredUserRef = db.collection("users").doc(referredUid);
        const referrerUserRef = db.collection("users").doc(referrerUid);
        const referredWalletRef = db.collection("coin_wallets").doc(referredUid);
        const referrerWalletRef = db.collection("coin_wallets").doc(referrerUid);
        const referredMemberRef = db.collection("registered_members").doc(referredUid);
        const referrerMemberRef = db.collection("registered_members").doc(referrerUid);
        const referredLbRef = db.collection("leaderboard").doc(referredUid);
        const referrerLbRef = db.collection("leaderboard").doc(referrerUid);
        const claimRef = db.collection("referral_claims").doc(`claim_${referredUid}`);
        const statsRef = db.collection("referrals").doc(`referrer_${referrerUid}`);
        const cfgRef = db.collection("admin_settings").doc("referral_config");

        const [
          referredDoc,
          referrerDoc,
          existingClaimDoc,
          statsDoc,
          referredLbDoc,
          referrerLbDoc
        ] = await Promise.all([
          transaction.get(referredUserRef),
          transaction.get(referrerUserRef),
          transaction.get(claimRef),
          transaction.get(statsRef),
          transaction.get(referredLbRef),
          transaction.get(referrerLbRef)
        ]);

        if (existingClaimDoc.exists || (referredDoc.exists && referredDoc.data()?.redeemedReferralCode)) {
          const prevCode = existingClaimDoc.data()?.referralCode || referredDoc.data()?.redeemedReferralCode;
          const e = new Error(`You have already redeemed a referral reward on this account (Code: ${prevCode}).`);
          e.statusCode = 409;
          throw e;
        }

        const statsData = statsDoc.exists ? (statsDoc.data() || {}) : {};
        const totalCount = Number(statsData.totalReferrals || 0);
        const dailyCounts = statsData.dailyCounts || {};
        const todayCount = Number(dailyCounts[dayKey] || 0);

        if (totalCount >= cfg.maxReferralsPerUser) {
          const e = new Error(`Referrer has reached the maximum lifetime referral limit (${cfg.maxReferralsPerUser}).`);
          e.statusCode = 429;
          throw e;
        }
        if (todayCount >= cfg.dailyReferralLimit) {
          const e = new Error(`Referrer has reached today's daily referral limit (${cfg.dailyReferralLimit}).`);
          e.statusCode = 429;
          throw e;
        }

        const referredCur = referredDoc.exists ? Number(referredDoc.data().coinBalance || 0) : 0;
        const referrerCur = referrerDoc.exists ? Number(referrerDoc.data().coinBalance || 0) : 0;
        const referredNew = referredCur + rewardCoins;
        const referrerNew = referrerCur + rewardCoins;

        const txIdBase = `ref_${referredUid}_${now}`;
        const referredTxId = `${txIdBase}_referred`;
        const referrerTxId = `${txIdBase}_referrer`;

        // Update referred user
        transaction.set(referredUserRef, {
          coinBalance: referredNew,
          coins: referredNew,
          redeemedReferralCode: cleanCode,
          referredByUid: referrerUid,
          referralRedeemedAt: now,
          lastWalletSync: now
        }, { merge: true });
        transaction.set(referredWalletRef, {
          uid: referredUid,
          balance: referredNew,
          coinBalance: referredNew,
          updatedAt: now
        }, { merge: true });
        transaction.set(referredMemberRef, {
          coinBalance: referredNew,
          coins: referredNew,
          lastWalletSync: now
        }, { merge: true });

        // Update referrer user
        transaction.set(referrerUserRef, {
          coinBalance: referrerNew,
          coins: referrerNew,
          lastWalletSync: now
        }, { merge: true });
        transaction.set(referrerWalletRef, {
          uid: referrerUid,
          balance: referrerNew,
          coinBalance: referrerNew,
          updatedAt: now
        }, { merge: true });
        transaction.set(referrerMemberRef, {
          coinBalance: referrerNew,
          coins: referrerNew,
          lastWalletSync: now
        }, { merge: true });

        // Update leaderboard qualifying earnings for both
        const referredName = (referredDoc.exists && referredDoc.data().displayName) || caller.name || "";
        const referrerName = (referrerDoc.exists && referrerDoc.data().displayName) || "";
        transaction.set(referredLbRef, buildLeaderboardCoinUpdates(referredLbDoc, referredUid, rewardCoins, now, referredName), { merge: true });
        transaction.set(referrerLbRef, buildLeaderboardCoinUpdates(referrerLbDoc, referrerUid, rewardCoins, now, referrerName), { merge: true });

        // Immutable transaction records for both accounts
        const referredTxPayload = {
          id: referredTxId,
          uid: referredUid,
          amount: rewardCoins,
          type: "CREDIT",
          reason: `Welcome Referral Bonus (Used Code: ${cleanCode})`,
          balanceAfter: referredNew,
          referralCode: cleanCode,
          counterpartyUid: referrerUid,
          status: "SUCCESS",
          timestamp: now
        };
        const referrerTxPayload = {
          id: referrerTxId,
          uid: referrerUid,
          amount: rewardCoins,
          type: "CREDIT",
          reason: `Referral Partner Reward (Friend joined with ${cleanCode})`,
          balanceAfter: referrerNew,
          referralCode: cleanCode,
          counterpartyUid: referredUid,
          status: "SUCCESS",
          timestamp: now
        };

        transaction.set(referredUserRef.collection("coin_transactions").doc(referredTxId), referredTxPayload);
        transaction.set(db.collection("coin_transactions").doc(referredTxId), referredTxPayload);
        transaction.set(referrerUserRef.collection("coin_transactions").doc(referrerTxId), referrerTxPayload);
        transaction.set(db.collection("coin_transactions").doc(referrerTxId), referrerTxPayload);

        // Claim & referrer limit counter updates
        transaction.set(claimRef, {
          id: claimRef.id,
          referredUid,
          referrerUid,
          referralCode: cleanCode,
          rewardCoins,
          referredRewardCoins: rewardCoins,
          referrerRewardCoins: rewardCoins,
          status: "VERIFIED",
          timestamp: now
        });

        transaction.set(statsRef, {
          uid: referrerUid,
          referrerUid,
          code: cleanCode,
          totalReferrals: totalCount + 1,
          dailyCounts: {
            ...dailyCounts,
            [dayKey]: todayCount + 1
          },
          lastReferralAt: now
        }, { merge: true });

        transaction.set(cfgRef, {
          totalCoinsDistributed: incrementVal(rewardCoins * 2),
          updatedAt: now
        }, { merge: true });

        return {
          rewardCoins,
          newBalance: referredNew,
          referrerNewBalance: referrerNew
        };
      });

      return res.status(200).json({
        success: true,
        referralCode: cleanCode,
        referrerUid,
        referredUid,
        rewardCoins: outcome.rewardCoins,
        referrerRewardedCoins: outcome.rewardCoins,
        newBalance: outcome.newBalance,
        message: `Success! +${outcome.rewardCoins} Coins added to both your wallet and your referrer.`
      });
    } catch (err) {
      return res.status(err.statusCode || 500).json({
        success: false,
        error: err.message || "Referral redemption failed"
      });
    }
  }

  /**
   * FIX 7: Authoritative server-side VIP Membership purchase & activation using wallet coins.
   */
  async function activateMembership(req, res) {
    try {
      const body = req.body || {};
      const caller = await authenticateCaller(req, auth, body.uid);
      const uid = caller.uid;
      const planId = String(body.planId || "").trim();
      const basePlan = DEFAULT_MEMBERSHIP_CONFIG.plans[planId];
      if (!basePlan) {
        return res.status(400).json({ success: false, error: `Invalid membership planId: ${planId}` });
      }

      let isEnabled = true;
      let priceCoins = basePlan.priceCoins;
      let durationDays = basePlan.durationDays;
      try {
        const cfgDoc = await db.collection("app_remote_settings").doc("membership_config").get();
        if (cfgDoc.exists) {
          const d = cfgDoc.data() || {};
          if (d.isEnabled === false) isEnabled = false;
          const fieldMap = {
            membership_7_days: ["price7DaysCoins", "duration7DaysDays"],
            membership_1_month: ["price1MonthCoins", "duration1MonthDays"],
            membership_90_days: ["price90DaysCoins", "duration90DaysDays"],
            membership_180_days: ["price180DaysCoins", "duration180DaysDays"],
            membership_365_days: ["price365DaysCoins", "duration365DaysDays"]
          };
          const [pField, dField] = fieldMap[planId];
          if (Number(d[pField]) > 0) priceCoins = Number(d[pField]);
          if (Number(d[dField]) > 0) durationDays = Number(d[dField]);
        }
      } catch (_) {}

      if (!isEnabled) {
        return res.status(403).json({ success: false, error: "Membership registration is currently paused by admin." });
      }

      const now = Date.now();
      const durationMs = durationDays * 86400000;
      const txId = `mrec_${now}_${crypto.randomUUID().slice(0, 8)}`;

      const outcome = await db.runTransaction(async (transaction) => {
        const userRef = db.collection("users").doc(uid);
        const walletRef = db.collection("coin_wallets").doc(uid);
        const memberRef = db.collection("registered_members").doc(uid);
        const lbRef = db.collection("leaderboard").doc(uid);
        const recordRef = db.collection("membership_records").doc(txId);

        const userDoc = await transaction.get(userRef);
        const curBalance = userDoc.exists ? Number(userDoc.data().coinBalance || 0) : 0;
        if (curBalance < priceCoins) {
          const e = new Error(`Insufficient Coins: Required ${priceCoins}, Available ${curBalance}`);
          e.statusCode = 400;
          e.code = "INSUFFICIENT_COINS";
          throw e;
        }

        const existingExpiry = userDoc.exists ? Number(userDoc.data().membershipExpiresAt || 0) : 0;
        const baseStart = existingExpiry > now ? existingExpiry : now;
        const newExpiry = baseStart + durationMs;
        const newBalance = curBalance - priceCoins;

        transaction.set(userRef, {
          coinBalance: newBalance,
          coins: newBalance,
          lastWalletSync: now,
          membershipActive: true,
          membershipPlan: planId,
          membershipStartedAt: now,
          membershipExpiresAt: newExpiry,
          hasVerifiedBadge: true,
          isVip: true,
          isAdFree: true,
          adFreeExpiresAt: newExpiry,
          updatedAt: now
        }, { merge: true });

        transaction.set(walletRef, {
          uid,
          balance: newBalance,
          coinBalance: newBalance,
          updatedAt: now
        }, { merge: true });

        transaction.set(memberRef, {
          coinBalance: newBalance,
          coins: newBalance,
          hasVerifiedBadge: true,
          isVip: true,
          membershipActive: true,
          membershipExpiresAt: newExpiry,
          lastWalletSync: now
        }, { merge: true });

        transaction.set(lbRef, {
          uid,
          hasVerifiedBadge: true,
          isVip: true,
          membershipActive: true,
          membershipExpiresAt: newExpiry,
          updatedAt: now,
          updatedAtMs: now
        }, { merge: true });

        const txPayload = {
          id: txId,
          uid,
          amount: priceCoins,
          type: "DEBIT",
          reason: `Activated ${basePlan.title} (${durationDays} Days)`,
          balanceAfter: newBalance,
          status: "SUCCESS",
          timestamp: now
        };
        transaction.set(userRef.collection("coin_transactions").doc(txId), txPayload);
        transaction.set(db.collection("coin_transactions").doc(txId), txPayload);

        const memberName = body.userName || userDoc.data()?.displayName || caller.name || "Shop Member";
        const memberEmail = body.userEmail || userDoc.data()?.email || caller.email || "";
        transaction.set(recordRef, {
          id: txId,
          uid,
          userName: memberName,
          userEmail: memberEmail,
          planId,
          planTitle: basePlan.title,
          coinsPaid: priceCoins,
          startedAtMs: now,
          expiresAtMs: newExpiry,
          status: "ACTIVE"
        });

        const notifId = `notif_mem_${txId}`;
        transaction.set(db.collection("admin_purchase_notifications").doc(notifId), {
          id: notifId,
          uid,
          userUid: uid,
          userDisplayName: memberName,
          userEmail: memberEmail,
          itemId: planId,
          itemName: basePlan.title,
          amountCoins: priceCoins,
          amountInr: 0,
          paymentMethod: "COINS",
          durationText: `${durationDays} Days`,
          purchaseTimestamp: now,
          activationTimestamp: now,
          expiryTimestamp: newExpiry,
          status: "Active",
          isRead: false
        }, { merge: true });

        return { newBalance, newExpiry, startedAtMs: now };
      });

      return res.status(200).json({
        success: true,
        planId,
        planTitle: basePlan.title,
        coinsPaid: priceCoins,
        durationDays,
        startedAtMs: outcome.startedAtMs,
        expiresAtMs: outcome.newExpiry,
        newBalance: outcome.newBalance
      });
    } catch (err) {
      return res.status(err.statusCode || 500).json({
        success: false,
        error: err.message || "Membership activation failed",
        code: err.code
      });
    }
  }

  /**
   * FIX 7: Authoritative server-side Shop Promotion activation using wallet coins.
   */
  async function activatePromotion(req, res) {
    try {
      const body = req.body || {};
      const caller = await authenticateCaller(req, auth, body.uid);
      const uid = caller.uid;
      const planId = String(body.planId || "").trim();

      let plan = DEFAULT_PROMOTION_PLANS[planId] ? { ...DEFAULT_PROMOTION_PLANS[planId] } : null;
      try {
        const planDoc = await db.collection("promotion_packages").doc(planId).get();
        if (planDoc.exists) {
          const d = planDoc.data() || {};
          plan = {
            id: planId,
            name: d.name || plan?.name || "Shop Promotion",
            durationDays: Math.max(1, Number(d.durationDays || plan?.durationDays || 7)),
            priceCoins: Math.max(1, Number(d.priceCoins || plan?.priceCoins || 200)),
            isEnabled: d.isEnabled !== false
          };
        }
      } catch (_) {}

      if (!plan || !plan.isEnabled) {
        return res.status(400).json({ success: false, error: `Invalid or disabled promotion plan: ${planId}` });
      }

      const now = Date.now();
      const durationMs = plan.durationDays * 86400000;
      const txId = `promo_tx_${now}_${crypto.randomUUID().slice(0, 8)}`;

      const outcome = await db.runTransaction(async (transaction) => {
        const userRef = db.collection("users").doc(uid);
        const walletRef = db.collection("coin_wallets").doc(uid);
        const memberRef = db.collection("registered_members").doc(uid);
        const shopRef = db.collection("promoted_shops").doc(uid);
        const purchaseRef = db.collection("promotion_purchases").doc(txId);

        const [userDoc, shopDoc] = await Promise.all([
          transaction.get(userRef),
          transaction.get(shopRef)
        ]);

        const curBalance = userDoc.exists ? Number(userDoc.data().coinBalance || 0) : 0;
        if (curBalance < plan.priceCoins) {
          const e = new Error(`Insufficient coins. Required: ${plan.priceCoins}, Available: ${curBalance}`);
          e.statusCode = 400;
          e.code = "INSUFFICIENT_COINS";
          throw e;
        }

        const existingExpiry = shopDoc.exists ? Number(shopDoc.data()?.promotionExpiryMs || 0) : 0;
        const baseStart = existingExpiry > now ? existingExpiry : now;
        const newExpiry = baseStart + durationMs;
        const newBalance = curBalance - plan.priceCoins;

        const uData = userDoc.exists ? (userDoc.data() || {}) : {};
        transaction.set(userRef, {
          coinBalance: newBalance,
          coins: newBalance,
          isShopPromoted: true,
          promotionExpiryMs: newExpiry,
          lastWalletSync: now
        }, { merge: true });

        transaction.set(walletRef, {
          uid,
          balance: newBalance,
          coinBalance: newBalance,
          updatedAt: now
        }, { merge: true });

        transaction.set(memberRef, {
          coinBalance: newBalance,
          coins: newBalance,
          lastWalletSync: now
        }, { merge: true });

        const shopPayload = {
          ownerId: uid,
          memberUid: uid,
          isPromoted: true,
          promotionStatus: "ACTIVE",
          promotionPlanId: plan.id,
          promotionPlanName: plan.name,
          promotionStartAtMs: shopDoc.exists && existingExpiry > now ? (shopDoc.data().promotionStartAtMs || now) : now,
          startAt: now,
          promotionExpiryDays: plan.durationDays,
          promotionExpiryMs: newExpiry,
          expiresAt: newExpiry,
          updatedAt: now,
          updatedAtMs: now
        };
        if (!shopDoc.exists) {
          shopPayload.shopName = uData.shopName || "My Store";
          shopPayload.ownerName = uData.displayName || caller.name || "";
          shopPayload.dashboardVisible = true;
          shopPayload.dashboardRemoved = false;
          shopPayload.storeVisible = true;
        }
        transaction.set(shopRef, shopPayload, { merge: true });

        transaction.set(purchaseRef, {
          id: txId,
          userId: uid,
          planId: plan.id,
          planName: plan.name,
          durationDays: plan.durationDays,
          coinsSpent: plan.priceCoins,
          timestamp: now,
          expiresAt: newExpiry,
          status: "ACTIVE"
        });

        const txPayload = {
          id: txId,
          uid,
          amount: plan.priceCoins,
          type: "DEBIT",
          reason: `Promotion: ${plan.name} (${plan.durationDays}d)`,
          balanceAfter: newBalance,
          status: "SUCCESS",
          timestamp: now
        };
        transaction.set(userRef.collection("coin_transactions").doc(txId), txPayload);
        transaction.set(db.collection("coin_transactions").doc(txId), txPayload);

        const notifId = `notif_promo_${txId}`;
        transaction.set(db.collection("admin_purchase_notifications").doc(notifId), {
          id: notifId,
          uid,
          userUid: uid,
          userDisplayName: uData.displayName || caller.name || "Shop Owner",
          userEmail: uData.email || caller.email || "",
          itemId: plan.id,
          itemName: `Shop Promotion: ${plan.name}`,
          amountCoins: plan.priceCoins,
          amountInr: 0,
          paymentMethod: "COINS",
          durationText: `${plan.durationDays} Days`,
          purchaseTimestamp: now,
          activationTimestamp: now,
          expiryTimestamp: newExpiry,
          status: "Active",
          isRead: false
        }, { merge: true });

        return { newBalance, newExpiry, startedAtMs: now };
      });

      return res.status(200).json({
        success: true,
        purchaseId: txId,
        planId: plan.id,
        planName: plan.name,
        durationDays: plan.durationDays,
        coinsSpent: plan.priceCoins,
        expiresAt: outcome.newExpiry,
        newBalance: outcome.newBalance
      });
    } catch (err) {
      return res.status(err.statusCode || 500).json({
        success: false,
        error: err.message || "Promotion activation failed",
        code: err.code
      });
    }
  }

  /**
   * FIX 3 & FIX 5: Server-validated coin reward claim (ads, 10-day program, milestones).
   */
  async function claimReward(req, res) {
    try {
      const body = req.body || {};
      const caller = await authenticateCaller(req, auth, body.uid);
      const uid = caller.uid;

      const eventId = String(body.eventId || "").trim();
      const rewardType = String(body.rewardType || "").trim().toUpperCase();
      const reason = String(body.reason || "Reward Earned").slice(0, 140);
      let amount = Number(body.coins || 0);

      if (!eventId || !Number.isInteger(amount) || amount <= 0) {
        return res.status(400).json({ success: false, error: "Invalid eventId or positive integer coin amount required" });
      }

      // Enforce hard per-reward-type bounds to prevent client tampering
      const maxCapByType = {
        WATCH_AD: 25,
        TEN_DAY_PROGRAM: 100,
        POST_TEN_DAY: 100,
        CUSTOM_REWARD: 200,
        WEEKLY_CHALLENGE: 250,
        ACADEMY_COURSE: 200
      };
      const cap = maxCapByType[rewardType] || 100;
      if (amount > cap) {
        return res.status(400).json({ success: false, error: `Requested reward (${amount}) exceeds allowed cap (${cap}) for ${rewardType}` });
      }

      const safeTxId = `rew_${crypto.createHash("sha256").update(`${uid}_${eventId}`).digest("hex").slice(0, 24)}`;
      const now = Date.now();
      const { dayKey } = getPeriodKeys(now);

      const outcome = await db.runTransaction(async (transaction) => {
        const userRef = db.collection("users").doc(uid);
        const walletRef = db.collection("coin_wallets").doc(uid);
        const memberRef = db.collection("registered_members").doc(uid);
        const lbRef = db.collection("leaderboard").doc(uid);
        const globalTxRef = db.collection("coin_transactions").doc(safeTxId);
        const userTxRef = userRef.collection("coin_transactions").doc(safeTxId);

        const [existingTx, userDoc, lbDoc] = await Promise.all([
          transaction.get(globalTxRef),
          transaction.get(userRef),
          transaction.get(lbRef)
        ]);

        if (existingTx.exists) {
          const curBal = userDoc.exists ? Number(userDoc.data().coinBalance || 0) : 0;
          return { alreadyClaimed: true, newBalance: curBal, coinsCredited: 0 };
        }

        if (rewardType === "WATCH_AD") {
          const dailyAdDate = userDoc.exists ? userDoc.data()?.lastRewardedAdDate : "";
          const dailyAdCoins = dailyAdDate === dayKey ? Number(userDoc.data()?.dailyRewardedAdCoins || 0) : 0;
          if (dailyAdCoins + amount > 500) {
            const e = new Error("Daily rewarded ad coin limit (500 coins) reached.");
            e.statusCode = 429;
            throw e;
          }
          transaction.set(userRef, {
            lastRewardedAdDate: dayKey,
            dailyRewardedAdCoins: dailyAdCoins + amount
          }, { merge: true });
        }

        const curBal = userDoc.exists ? Number(userDoc.data().coinBalance || 0) : 0;
        const newBal = curBal + amount;

        transaction.set(userRef, {
          coinBalance: newBal,
          coins: newBal,
          lastWalletSync: now
        }, { merge: true });
        transaction.set(walletRef, {
          uid,
          balance: newBal,
          coinBalance: newBal,
          updatedAt: now
        }, { merge: true });
        transaction.set(memberRef, {
          coinBalance: newBal,
          coins: newBal,
          lastWalletSync: now
        }, { merge: true });

        const displayName = (userDoc.exists && userDoc.data().displayName) || caller.name || "";
        transaction.set(lbRef, buildLeaderboardCoinUpdates(lbDoc, uid, amount, now, displayName), { merge: true });

        const txPayload = {
          id: safeTxId,
          uid,
          amount,
          type: "CREDIT",
          reason,
          rewardType,
          eventId,
          balanceAfter: newBal,
          status: "SUCCESS",
          timestamp: now
        };
        transaction.set(globalTxRef, txPayload);
        transaction.set(userTxRef, txPayload);

        return { alreadyClaimed: false, newBalance: newBal, coinsCredited: amount };
      });

      return res.status(200).json({
        success: true,
        alreadyClaimed: outcome.alreadyClaimed,
        coinsCredited: outcome.coinsCredited,
        newBalance: outcome.newBalance,
        txId: safeTxId
      });
    } catch (err) {
      return res.status(err.statusCode || 500).json({
        success: false,
        error: err.message || "Reward claim failed"
      });
    }
  }

  /**
   * FIX 3 & FIX 5: Server-validated coin spend for store items, templates, badges, comments, IMEI checks.
   */
  async function spendCoins(req, res) {
    try {
      const body = req.body || {};
      const caller = await authenticateCaller(req, auth, body.uid);
      const uid = caller.uid;

      const spendId = String(body.spendId || crypto.randomUUID()).trim();
      const spendType = String(body.spendType || "GENERAL").trim().toUpperCase();
      const itemId = String(body.itemId || "").trim();
      const reason = String(body.reason || "Coin Spend").slice(0, 140);
      let coinsCost = Number(body.amount || 0);

      if (!Number.isInteger(coinsCost) || coinsCost <= 0) {
        return res.status(400).json({ success: false, error: "Positive integer coin cost required" });
      }

      // Optional catalog lookup to prevent client underpricing
      if (spendType === "VERIFIED_BADGE") coinsCost = Math.max(coinsCost, 50);
      if (spendType === "PREMIUM_UI") coinsCost = Math.max(coinsCost, 150);
      if (spendType === "IMEI_CHECK") {
        const checksCount = Number(body.checksCount || 0);
        if (checksCount === 1) {
          coinsCost = 20;
        } else if (checksCount === 5) {
          coinsCost = 50;
        } else {
          return res.status(400).json({
            success: false,
            error: "Invalid IMEI check pack. Only 1 check (20 coins) or 5 checks (50 coins) are allowed."
          });
        }
      }

      const safeTxId = `sp_${crypto.createHash("sha256").update(`${uid}_${spendId}`).digest("hex").slice(0, 24)}`;
      const now = Date.now();

      const outcome = await db.runTransaction(async (transaction) => {
        const userRef = db.collection("users").doc(uid);
        const walletRef = db.collection("coin_wallets").doc(uid);
        const memberRef = db.collection("registered_members").doc(uid);
        const globalTxRef = db.collection("coin_transactions").doc(safeTxId);
        const userTxRef = userRef.collection("coin_transactions").doc(safeTxId);

        const [existingTx, userDoc] = await Promise.all([
          transaction.get(globalTxRef),
          transaction.get(userRef)
        ]);

        if (existingTx.exists) {
          const cur = userDoc.exists ? Number(userDoc.data().coinBalance || 0) : 0;
          const curChecks = userDoc.exists ? Number(userDoc.data().imeiRemainingChecks || 0) : 0;
          return { alreadyProcessed: true, newBalance: cur, imeiRemainingChecks: curChecks };
        }

        const curBal = userDoc.exists ? Number(userDoc.data().coinBalance || 0) : 0;
        if (curBal < coinsCost) {
          const e = new Error(`Insufficient coins. Required: ${coinsCost}, Available: ${curBal}`);
          e.statusCode = 400;
          e.code = "INSUFFICIENT_COINS";
          throw e;
        }

        const newBal = curBal - coinsCost;
        const userUpdates = {
          coinBalance: newBal,
          coins: newBal,
          lastWalletSync: now
        };
        let updatedImeiChecks = userDoc.exists ? Number(userDoc.data().imeiRemainingChecks || 0) : 0;
        let expiryTs = 0;
        if (spendType === "VERIFIED_BADGE") {
          userUpdates.hasVerifiedBadge = true;
          userUpdates.verifiedBadgeUnlockedAt = now;
        } else if (spendType === "PREMIUM_UI") {
          expiryTs = now + (30 * 86400000);
          userUpdates.hasPremiumUi = true;
          userUpdates.premiumUiUntil = expiryTs;
          userUpdates.adFreeExpiresAt = expiryTs;
        } else if (spendType === "IMEI_CHECK" && Number(body.checksCount) > 0) {
          updatedImeiChecks += Number(body.checksCount);
          userUpdates.imeiRemainingChecks = updatedImeiChecks;
        }

        transaction.set(userRef, userUpdates, { merge: true });
        transaction.set(walletRef, { uid, balance: newBal, coinBalance: newBal, updatedAt: now }, { merge: true });
        transaction.set(memberRef, { coinBalance: newBal, coins: newBal, lastWalletSync: now }, { merge: true });

        if (spendType === "VERIFIED_BADGE") {
          transaction.set(db.collection("leaderboard").doc(uid), { hasVerifiedBadge: true, updatedAt: now }, { merge: true });
        }

        if (itemId && (spendType === "INVOICE_TEMPLATE" || spendType === "STORE_ITEM")) {
          const expiresAt = body.isTemporary && Number(body.validityDays) > 0
            ? now + (Number(body.validityDays) * 86400000)
            : 0;
          expiryTs = expiresAt;
          transaction.set(userRef.collection("purchased_store_items").doc(itemId), {
            itemId,
            uid,
            price: coinsCost,
            itemName: reason,
            itemType: spendType,
            isTemporary: Boolean(body.isTemporary),
            expiresAt,
            unlockedAt: now
          }, { merge: true });
          if (spendType === "INVOICE_TEMPLATE") {
            transaction.set(userRef.collection("unlocked_templates").doc(itemId), {
              templateId: itemId,
              uid,
              unlockMethod: "COINS",
              coinsPaid: coinsCost,
              unlockedAt: now
            }, { merge: true });
          }
        }

        if (spendType === "INVOICE_TEMPLATE" || spendType === "STORE_ITEM" || spendType === "VERIFIED_BADGE" || spendType === "PREMIUM_UI" || spendType === "IMEI_CHECK") {
          const notifId = `notif_sp_${safeTxId}`;
          const uData = userDoc.exists ? (userDoc.data() || {}) : {};
          const durationText = body.isTemporary && Number(body.validityDays) > 0
            ? `${Number(body.validityDays)} Days`
            : (spendType === "PREMIUM_UI" ? "30 Days" : "Permanent");
          transaction.set(db.collection("admin_purchase_notifications").doc(notifId), {
            id: notifId,
            uid,
            userUid: uid,
            userDisplayName: uData.displayName || uData.name || caller.name || "Shop Member",
            userEmail: uData.email || caller.email || "",
            itemId: itemId || spendType.toLowerCase(),
            itemName: reason,
            amountCoins: coinsCost,
            amountInr: 0,
            paymentMethod: "COINS",
            durationText,
            purchaseTimestamp: now,
            activationTimestamp: now,
            expiryTimestamp: expiryTs,
            status: "Active",
            isRead: false
          }, { merge: true });
        }

        const txPayload = {
          id: safeTxId,
          uid,
          amount: coinsCost,
          type: "DEBIT",
          reason,
          spendType,
          itemId: itemId || null,
          balanceAfter: newBal,
          status: "SUCCESS",
          timestamp: now
        };
        transaction.set(globalTxRef, txPayload);
        transaction.set(userTxRef, txPayload);

        return { alreadyProcessed: false, newBalance: newBal, imeiRemainingChecks: updatedImeiChecks };
      });

      return res.status(200).json({
        success: true,
        alreadyProcessed: outcome.alreadyProcessed,
        newBalance: outcome.newBalance,
        imeiRemainingChecks: outcome.imeiRemainingChecks,
        txId: safeTxId
      });
    } catch (err) {
      return res.status(err.statusCode || 500).json({
        success: false,
        error: err.message || "Spend coins failed",
        code: err.code
      });
    }
  }

  /**
   * FIX 5: Server-managed leaderboard lifetime like toggle so clients cannot forge leaderboard stats.
   */
  async function toggleLeaderboardLike(req, res) {
    try {
      const body = req.body || {};
      const caller = await authenticateCaller(req, auth, body.voterUid);
      const voterUid = caller.uid;
      const targetUid = String(body.targetUid || "").trim();
      if (isInvalidPlaceholderUid(targetUid)) {
        return res.status(400).json({ success: false, error: "Valid targetUid is required" });
      }
      if (targetUid === voterUid) {
        return res.status(400).json({ success: false, error: "You cannot like your own leaderboard entry" });
      }

      const now = Date.now();
      const result = await db.runTransaction(async (transaction) => {
        const lbRef = db.collection("leaderboard").doc(targetUid);
        const lbDoc = await transaction.get(lbRef);
        const data = lbDoc.exists ? (lbDoc.data() || {}) : {};
        const likedBy = Array.isArray(data.likedByUsers) ? [...data.likedByUsers] : [];
        const currentLikes = Number(data.lifetimeLikes || 0);
        const alreadyLiked = likedBy.includes(voterUid);

        let nextLikes;
        let nextIsLiked;
        if (alreadyLiked) {
          nextLikes = Math.max(0, currentLikes - 1);
          nextIsLiked = false;
          transaction.set(lbRef, {
            uid: targetUid,
            lifetimeLikes: nextLikes,
            likedByUsers: arrayRemoveVal(voterUid),
            updatedAt: now
          }, { merge: true });
        } else {
          nextLikes = currentLikes + 1;
          nextIsLiked = true;
          transaction.set(lbRef, {
            uid: targetUid,
            lifetimeLikes: nextLikes,
            likedByUsers: arrayUnionVal(voterUid),
            updatedAt: now
          }, { merge: true });
        }

        return { newLikes: nextLikes, isLiked: nextIsLiked };
      });

      return res.status(200).json({
        success: true,
        targetUid,
        newLikes: result.newLikes,
        isLiked: result.isLiked
      });
    } catch (err) {
      return res.status(err.statusCode || 500).json({
        success: false,
        error: err.message || "Failed to toggle like"
      });
    }
  }

  const inFlightImeiLookups = new Set();

  function sanitizeImeiApiKey(rawKey) {
    const trimmed = String(rawKey || "").replace(/^["'\s]+|["'\s]+$/g, "");
    if (!trimmed || /^DEFAULT_KEY$/i.test(trimmed) || /^PLACEHOLDER$/i.test(trimmed)) return "";
    if (trimmed.includes("key=")) {
      const q = trimmed.includes("?") ? trimmed.split("?")[1] : trimmed;
      for (const part of q.split("&")) {
        const [k, v] = part.split("=");
        if (k && k.trim().toLowerCase() === "key" && v && v.trim()) return v.trim();
      }
    }
    return trimmed;
  }

  async function resolveImeiAdminOrVip(uid, callerEmail, now) {
    if (uid === SUPER_ADMIN_UID && SUPER_ADMIN_EMAILS.has(callerEmail)) {
      return true;
    }
    try {
      const roleDoc = await db.collection("admin_roles").doc(uid).get();
      if (roleDoc && roleDoc.exists) {
        const rData = roleDoc.data() || {};
        if (rData.isActive === true && (!rData.uid || String(rData.uid).trim() === uid)) {
          return true;
        }
      }
    } catch (err) {
      const msg = String(err && err.message || "");
      const isPerm = msg.includes("PERMISSION_DENIED") || (err && err.code === 7);
      console.error(`[IMEI Admin Check] Firestore error verifying admin_roles: ${msg}`);
      const dbErr = new Error(
        isPerm
          ? "Backend database permission denied. Check Firestore service account IAM roles."
          : "Backend database unavailable while verifying admin privileges."
      );
      dbErr.statusCode = 503;
      dbErr.errorType = "DATABASE_UNAVAILABLE";
      throw dbErr;
    }

    try {
      const userDoc = await db.collection("users").doc(uid).get();
      const uData = userDoc && userDoc.exists ? (userDoc.data() || {}) : {};
      if ((uData.membershipActive === true || uData.isVip === true) && Number(uData.membershipExpiresAt || 0) > now) {
        return true;
      }
    } catch (err) {
      const msg = String(err && err.message || "");
      const isPerm = msg.includes("PERMISSION_DENIED") || (err && err.code === 7);
      console.error(`[IMEI VIP Check] Firestore error verifying users: ${msg}`);
      const dbErr = new Error(
        isPerm
          ? "Backend database permission denied. Check Firestore service account IAM roles."
          : "Backend database unavailable while verifying VIP privileges."
      );
      dbErr.statusCode = 503;
      dbErr.errorType = "DATABASE_UNAVAILABLE";
      throw dbErr;
    }

    return false;
  }

  function buildImeiQuotaState(uData, todayDate, isVipUnlimited) {
    const hasUsedDailyFree = String(uData?.dailyImeiFreeDate || "") === todayDate && uData?.dailyImeiFreeUsed === true;
    const remainingChecks = Math.max(0, Number(uData?.imeiRemainingChecks || 0));
    const dailyFreeAvailable = isVipUnlimited || !hasUsedDailyFree;
    const dailyAdUnlocksUsed = String(uData?.dailyImeiAdDate || "") === todayDate
      ? Math.max(0, Number(uData?.dailyImeiAdUnlocks || 0))
      : 0;
    return {
      todayDate,
      timezone: "Asia/Kolkata",
      isVipUnlimited: Boolean(isVipUnlimited),
      dailyFreeAvailable,
      hasUsedDailyFree,
      remainingChecks,
      dailyAdUnlocksUsed
    };
  }

  /**
   * Returns authoritative server IMEI daily free allowance & remaining unlocked checks (Asia/Kolkata).
   */
  async function getImeiStatus(req, res) {
    try {
      const body = req.body || {};
      const caller = await authenticateCaller(req, auth, body.uid);
      const uid = caller.uid;
      const now = Date.now();
      const todayDate = getKolkataDayKey(now);
      const callerEmail = String(caller.email || "").trim().toLowerCase();

      const isVipUnlimited = await resolveImeiAdminOrVip(uid, callerEmail, now);
      let userDoc;
      try {
        userDoc = await db.collection("users").doc(uid).get();
      } catch (docErr) {
        const msg = String(docErr && docErr.message || "");
        const isPerm = msg.includes("PERMISSION_DENIED") || (docErr && docErr.code === 7);
        console.error(`[IMEI Status] Firestore error reading users: ${msg}`);
        const dbErr = new Error(
          isPerm
            ? "Backend database permission denied. Check Firestore service account IAM roles."
            : "Backend database unavailable."
        );
        dbErr.statusCode = 503;
        dbErr.errorType = "DATABASE_UNAVAILABLE";
        throw dbErr;
      }

      const uData = userDoc && userDoc.exists ? (userDoc.data() || {}) : {};
      const quota = buildImeiQuotaState(uData, todayDate, isVipUnlimited);

      return res.status(200).json({
        success: true,
        ...quota
      });
    } catch (err) {
      return res.status(err.statusCode || 500).json({
        success: false,
        errorType: err.errorType || "UNKNOWN",
        error: err.message || "Failed to fetch IMEI status"
      });
    }
  }

  /**
   * Server-side authenticated IMEI proxy so IMEICHECK_API_KEY never leaves trusted backend servers.
   * Enforces 1 free successful IMEI check per calendar day (Asia/Kolkata) per authenticated user,
   * with atomic reservation and strict rollback on any failed/unsuccessful verification.
   */
  async function checkImei(req, res) {
    let flightKey = null;
    try {
      const body = req.body || {};
      const caller = await authenticateCaller(req, auth, body.uid);
      const uid = caller.uid;

      const cleanImei = String(body.imei || "").trim();
      if (!/^\d{15}$/.test(cleanImei)) {
        return res.status(400).json({
          success: false,
          errorType: "INVALID_IMEI",
          error: "IMEI must be exactly 15 numeric digits."
        });
      }

      const apiKey = sanitizeImeiApiKey(typeof getImeiCheckApiKey === "function" ? getImeiCheckApiKey() : "");
      if (!apiKey) {
        return res.status(503).json({
          success: false,
          errorType: "AUTH_ERROR",
          error: "IMEI verification service key (IMEICHECK_API_KEY) is not configured on the backend."
        });
      }

      flightKey = `${uid}:${cleanImei}`;
      if (inFlightImeiLookups.has(flightKey)) {
        return res.status(429).json({
          success: false,
          errorType: "LIMIT_EXCEEDED",
          error: "An IMEI verification for this number is already in progress. Please wait."
        });
      }
      inFlightImeiLookups.add(flightKey);

      const now = Date.now();
      const todayDate = getKolkataDayKey(now);
      const userRef = db.collection("users").doc(uid);
      const callerEmail = String(caller.email || "").trim().toLowerCase();
      const isAdminOrVip = await resolveImeiAdminOrVip(uid, callerEmail, now);

      let eligibilityMode = isAdminOrVip ? "VIP" : null;
      let reservation = { mode: "VIP", reserved: false };

      if (!isAdminOrVip) {
        try {
          reservation = await db.runTransaction(async (transaction) => {
            const freshDoc = await transaction.get(userRef);
            const fData = freshDoc.exists ? (freshDoc.data() || {}) : {};
            const hasUsedDailyToday = String(fData.dailyImeiFreeDate || "") === todayDate && fData.dailyImeiFreeUsed === true;
            const rem = Math.max(0, Number(fData.imeiRemainingChecks || 0));

            if (!hasUsedDailyToday) {
              transaction.set(userRef, {
                dailyImeiFreeDate: todayDate,
                dailyImeiFreeUsed: true,
                updatedAt: now
              }, { merge: true });
              return {
                mode: "DAILY_FREE",
                reserved: true,
                prevDate: fData.dailyImeiFreeDate || "",
                prevUsed: Boolean(fData.dailyImeiFreeUsed)
              };
            } else if (rem > 0) {
              transaction.set(userRef, {
                imeiRemainingChecks: rem - 1,
                updatedAt: now
              }, { merge: true });
              return { mode: "PAID_CHECK", reserved: true };
            }

            const e = new Error("Today's free IMEI check has been used. Watch 1 rewarded ad to unlock your next IMEI check.");
            e.statusCode = 402;
            e.errorType = "QUOTA_EXCEEDED";
            e.quota = buildImeiQuotaState(fData, todayDate, false);
            throw e;
          });
        } catch (txErr) {
          if (txErr.statusCode === 402) {
            throw txErr;
          }
          const msg = String(txErr && txErr.message || "");
          const isPerm = msg.includes("PERMISSION_DENIED") || (txErr && txErr.code === 7);
          console.error(`[IMEI Quota] Firestore quota transaction error: ${msg}`);
          const dbErr = new Error(
            isPerm
              ? "Backend database permission denied. Check Firestore service account IAM roles."
              : "Backend database unavailable while checking IMEI quota."
          );
          dbErr.statusCode = 503;
          dbErr.errorType = "DATABASE_UNAVAILABLE";
          throw dbErr;
        }
        eligibilityMode = reservation.mode;
      }

      async function rollbackReservation() {
        if (!reservation || !reservation.reserved) return;
        await db.runTransaction(async (transaction) => {
          const freshDoc = await transaction.get(userRef);
          const fData = freshDoc.exists ? (freshDoc.data() || {}) : {};
          if (reservation.mode === "DAILY_FREE") {
            transaction.set(userRef, {
              dailyImeiFreeDate: reservation.prevDate || "",
              dailyImeiFreeUsed: Boolean(reservation.prevUsed && reservation.prevDate === todayDate),
              updatedAt: Date.now()
            }, { merge: true });
          } else if (reservation.mode === "PAID_CHECK") {
            transaction.set(userRef, {
              imeiRemainingChecks: Math.max(0, Number(fData.imeiRemainingChecks || 0)) + 1,
              updatedAt: Date.now()
            }, { merge: true });
          }
        });
      }

      const upstreamUrl = `https://alpha.imeicheck.com/api/free_with_key/modelBrandName?key=${encodeURIComponent(apiKey)}&imei=${encodeURIComponent(cleanImei)}&format=json`;
      let upstreamResp;
      const controller = new AbortController();
      const timeoutHandle = setTimeout(() => controller.abort(), 12000);
      try {
        upstreamResp = await fetch(upstreamUrl, {
          method: "GET",
          signal: controller.signal,
          headers: {
            Accept: "application/json",
            "User-Agent": "MS-Shop-Manager/10.0 (Backend)"
          }
        });
      } catch (fetchErr) {
        clearTimeout(timeoutHandle);
        await rollbackReservation();
        const isTimeout = fetchErr && fetchErr.name === "AbortError";
        return res.status(isTimeout ? 504 : 502).json({
          success: false,
          errorType: isTimeout ? "TIMEOUT" : "NETWORK_ERROR",
          error: isTimeout ? "IMEI lookup provider timed out. Please try again." : "Failed to connect to IMEI lookup provider."
        });
      }
      clearTimeout(timeoutHandle);

      const rawText = (await upstreamResp.text()).trim();
      if (!rawText || rawText.startsWith("<") || /<html/i.test(rawText) || !upstreamResp.ok) {
        await rollbackReservation();
        return res.status(upstreamResp.status === 429 ? 429 : 502).json({
          success: false,
          errorType: upstreamResp.status === 429 ? "LIMIT_EXCEEDED" : "INVALID_RESPONSE",
          error: upstreamResp.status === 429
            ? "IMEI provider rate limit exceeded. Please wait and try again."
            : `IMEI provider returned HTTP ${upstreamResp.status}.`
        });
      }

      let parsed;
      try {
        parsed = JSON.parse(rawText);
      } catch (_) {
        await rollbackReservation();
        return res.status(502).json({
          success: false,
          errorType: "INVALID_RESPONSE",
          error: "Failed to parse IMEI lookup provider response."
        });
      }

      if (parsed.error || String(parsed.status || "").toLowerCase() === "rejected") {
        await rollbackReservation();
        const errText = String(parsed.error || parsed.result || "IMEI lookup rejected").replace(/<br\s*\/?>/gi, " ").trim();
        const lowerErr = errText.toLowerCase();
        let statusCode = 400;
        let errorType = "UPSTREAM_REJECTED";
        if (lowerErr.includes("invalid key")) {
          statusCode = 503;
          errorType = "AUTH_ERROR";
        } else if (lowerErr.includes("limit")) {
          statusCode = 429;
          errorType = "LIMIT_EXCEEDED";
        } else if (lowerErr.includes("invalid tac") || lowerErr.includes("not found")) {
          statusCode = 404;
          errorType = "NOT_FOUND";
        } else if (lowerErr.includes("invalid imei")) {
          statusCode = 400;
          errorType = "INVALID_IMEI";
        }
        return res.status(statusCode).json({ success: false, errorType, error: errText });
      }

      const cleanData = { ...parsed };
      for (const sKey of ["key", "api_key", "token", "secret", "password", "auth"]) {
        delete cleanData[sKey];
      }

      const obj = cleanData.object && typeof cleanData.object === "object" ? cleanData.object : cleanData;
      const hasDeviceFields = Boolean(
        (obj.brand && String(obj.brand).trim()) ||
        (obj.name && String(obj.name).trim()) ||
        (obj.model && String(obj.model).trim()) ||
        (cleanData.brand && String(cleanData.brand).trim()) ||
        (cleanData.model && String(cleanData.model).trim()) ||
        (cleanData.name && String(cleanData.name).trim())
      );
      if (!hasDeviceFields) {
        await rollbackReservation();
        return res.status(404).json({
          success: false,
          errorType: "NOT_FOUND",
          error: "Device identification details unavailable for this IMEI."
        });
      }

      let fDataFinal = {};
      try {
        const freshDocFinal = await userRef.get();
        if (freshDocFinal && freshDocFinal.exists) {
          fDataFinal = freshDocFinal.data() || {};
        }
      } catch (freshErr) {
        console.warn(`[IMEI Post-Check] Could not re-fetch user quota: ${freshErr.message}`);
      }
      const quota = buildImeiQuotaState(fDataFinal, todayDate, isAdminOrVip);

      return res.status(200).json({
        success: true,
        imei: cleanImei,
        eligibilityMode,
        ...quota,
        data: cleanData
      });
    } catch (err) {
      return res.status(err.statusCode || 500).json({
        success: false,
        errorType: err.errorType || "UNKNOWN",
        ...(err.quota || {}),
        error: err.message || "IMEI lookup failed"
      });
    } finally {
      if (flightKey) {
        inFlightImeiLookups.delete(flightKey);
      }
    }
  }

  /**
   * Records completion of 1 rewarded ad and grants 1 IMEI safety check (daily cap & idempotency enforced server-side).
   */
  async function unlockImeiAd(req, res) {
    try {
      const body = req.body || {};
      const caller = await authenticateCaller(req, auth, body.uid);
      const uid = caller.uid;

      const rawUnlockId = String(body.unlockId || body.eventId || "").trim();
      const now = Date.now();
      const todayDate = getKolkataDayKey(now);
      const isVipUnlimited = await resolveImeiAdminOrVip(uid, String(caller.email || "").trim().toLowerCase(), now);

      let outcome;
      try {
        outcome = await db.runTransaction(async (transaction) => {
          const userRef = db.collection("users").doc(uid);
          const safeUnlockDocId = rawUnlockId
            ? `ad_${crypto.createHash("sha256").update(`${uid}_${rawUnlockId}`).digest("hex").slice(0, 24)}`
            : null;
          const unlockRef = safeUnlockDocId ? db.collection("imei_ad_unlocks").doc(safeUnlockDocId) : null;

          const [userDoc, existingUnlock] = await Promise.all([
            transaction.get(userRef),
            unlockRef ? transaction.get(unlockRef) : Promise.resolve(null)
          ]);
          const uData = userDoc.exists ? (userDoc.data() || {}) : {};

          if (existingUnlock && existingUnlock.exists) {
            const curQuota = buildImeiQuotaState(uData, todayDate, isVipUnlimited);
            return {
              alreadyProcessed: true,
              newRemainingChecks: curQuota.remainingChecks,
              dailyCount: curQuota.dailyAdUnlocksUsed,
              quota: curQuota
            };
          }

          const prevDate = String(uData.dailyImeiAdDate || "");
          const todayCount = prevDate === todayDate ? Number(uData.dailyImeiAdUnlocks || 0) : 0;

          if (todayCount >= 10) {
            const e = new Error("Daily rewarded IMEI ad unlock limit (10) reached. Try again tomorrow.");
            e.statusCode = 429;
            throw e;
          }

          const nextRemaining = Math.max(0, Number(uData.imeiRemainingChecks || 0)) + 1;
          const nextDailyCount = todayCount + 1;
          const updatedUser = {
            ...uData,
            imeiRemainingChecks: nextRemaining,
            dailyImeiAdDate: todayDate,
            dailyImeiAdUnlocks: nextDailyCount
          };

          transaction.set(userRef, {
            imeiRemainingChecks: nextRemaining,
            dailyImeiAdDate: todayDate,
            dailyImeiAdUnlocks: nextDailyCount,
            updatedAt: now
          }, { merge: true });

          if (unlockRef) {
            transaction.set(unlockRef, {
              id: safeUnlockDocId,
              uid,
              unlockId: rawUnlockId,
              todayDate,
              grantedChecks: 1,
              timestamp: now
            });
          }

          return {
            alreadyProcessed: false,
            newRemainingChecks: nextRemaining,
            dailyCount: nextDailyCount,
            quota: buildImeiQuotaState(updatedUser, todayDate, isVipUnlimited)
          };
        });
      } catch (txErr) {
        if (txErr.statusCode === 429) {
          throw txErr;
        }
        const msg = String(txErr && txErr.message || "");
        const isPerm = msg.includes("PERMISSION_DENIED") || (txErr && txErr.code === 7);
        console.error(`[IMEI Ad Unlock] Firestore error: ${msg}`);
        const dbErr = new Error(
          isPerm
            ? "Backend database permission denied. Check Firestore service account IAM roles."
            : "Backend database unavailable while unlocking check."
        );
        dbErr.statusCode = 503;
        dbErr.errorType = "DATABASE_UNAVAILABLE";
        throw dbErr;
      }

      return res.status(200).json({
        success: true,
        alreadyProcessed: outcome.alreadyProcessed,
        newRemainingChecks: outcome.newRemainingChecks,
        dailyCount: outcome.dailyCount,
        ...outcome.quota
      });
    } catch (err) {
      return res.status(err.statusCode || 500).json({
        success: false,
        errorType: err.errorType || "UNKNOWN",
        error: err.message || "Failed to unlock IMEI check via ad"
      });
    }
  }

  return {
    createRazorpayOrder,
    verifyRazorpayPayment,
    verifyGooglePlayPurchase,
    reportExternalTransactionStart,
    registerReferralCode,
    redeemReferral,
    activateMembership,
    activatePromotion,
    claimReward,
    spendCoins,
    toggleLeaderboardLike,
    getImeiStatus,
    checkImei,
    unlockImeiAd
  };
}

module.exports = {
  APP_PACKAGE_NAME,
  SUPER_ADMIN_UID,
  SUPER_ADMIN_EMAILS,
  COIN_PACKAGES,
  DEFAULT_MEMBERSHIP_CONFIG,
  DEFAULT_PROMOTION_PLANS,
  DEFAULT_REFERRAL_CONFIG,
  calculateCustomCoinPriceInr,
  getReferralCodeForUid,
  isInvalidPlaceholderUid,
  getPeriodKeys,
  getKolkataDayKey,
  buildLeaderboardCoinUpdates,
  authenticateCaller,
  resolveAuthoritativePackage,
  createHandlers
};
