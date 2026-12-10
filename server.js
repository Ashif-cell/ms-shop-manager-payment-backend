const express = require("express");
const Razorpay = require("razorpay");
const crypto = require("crypto");
const admin = require("firebase-admin");
const { APP_PACKAGE_NAME, createHandlers } = require("./payment-core");

const app = express();
app.use(express.json({
  limit: "1mb",
  verify: (req, res, buf) => {
    req.rawBody = buf;
  }
}));

const PORT = process.env.PORT || 3000;

app.get("/", (req, res) => {
  res.send("MS Shop Manager Payment Backend is running");
});

function getRazorpay() {
  if (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET) {
    throw new Error("Razorpay credentials are not configured (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET missing)");
  }
  return {
    client: new Razorpay({
      key_id: process.env.RAZORPAY_KEY_ID,
      key_secret: process.env.RAZORPAY_KEY_SECRET
    }),
    keyId: process.env.RAZORPAY_KEY_ID,
    keySecret: process.env.RAZORPAY_KEY_SECRET
  };
}

function initFirebase() {
  if (admin.apps.length) return admin.app();
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON ||
    process.env.GOOGLE_SERVICE_ACCOUNT_JSON ||
    process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON;
  if (!raw) throw new Error("Firebase service account is not configured (FIREBASE_SERVICE_ACCOUNT_JSON missing)");

  const serviceAccount = typeof raw === "string" ? JSON.parse(raw) : { ...raw };
  if (serviceAccount.private_key && serviceAccount.private_key.includes("\\n")) {
    serviceAccount.private_key = serviceAccount.private_key.replace(/\\n/g, "\n");
  }

  const projectId = serviceAccount.project_id || "st-topup";
  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount),
    projectId
  });
  return admin.app();
}

async function getGooglePlayAccessToken() {
  const raw = process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON ||
    process.env.GOOGLE_SERVICE_ACCOUNT_JSON ||
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!raw) {
    throw new Error("Google Play service account is not configured (GOOGLE_PLAY_SERVICE_ACCOUNT_JSON / FIREBASE_SERVICE_ACCOUNT_JSON missing)");
  }

  const credentials = typeof raw === "string" ? JSON.parse(raw) : { ...raw };
  const client_email = credentials.client_email;
  let private_key = credentials.private_key;

  if (!client_email || !private_key) {
    throw new Error("Invalid service account JSON: missing client_email or private_key");
  }

  if (private_key.includes("\\n")) {
    private_key = private_key.replace(/\\n/g, "\n");
  }

  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const claim = Buffer.from(JSON.stringify({
    iss: client_email,
    scope: "https://www.googleapis.com/auth/androidpublisher",
    aud: "https://oauth2.googleapis.com/token",
    exp: now + 3600,
    iat: now
  })).toString("base64url");

  const signature = crypto.createSign("RSA-SHA256")
    .update(`${header}.${claim}`)
    .sign(private_key, "base64url");

  const jwt = `${header}.${claim}.${signature}`;

  const tokenResp = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${jwt}`
  });

  if (!tokenResp.ok) {
    const errText = await tokenResp.text();
    throw new Error(`Google OAuth2 token exchange failed HTTP ${tokenResp.status}: ${errText}`);
  }

  const tokenData = await tokenResp.json();
  return tokenData.access_token;
}

async function verifyGooglePlayPurchaseToken(packageName, productId, token) {
  const accessToken = await getGooglePlayAccessToken();
  const url = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${packageName}/purchases/products/${productId}/tokens/${token}`;

  const resp = await fetch(url, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json"
    }
  });

  if (!resp.ok) {
    const errText = await resp.text();
    return {
      ok: false,
      verified: false,
      status: resp.status,
      error: `Google Play API returned HTTP ${resp.status}: ${errText}`
    };
  }

  const data = await resp.json();
  return {
    ok: data.purchaseState === 0,
    verified: data.purchaseState === 0,
    orderId: data.orderId || null,
    purchaseState: data.purchaseState,
    data
  };
}

async function consumeGooglePlayPurchaseToken(packageName, productId, token) {
  try {
    const accessToken = await getGooglePlayAccessToken();
    const url = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${packageName}/purchases/products/${productId}/tokens/${token}:consume`;

    const resp = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json"
      }
    });

    if (!resp.ok) {
      const errText = await resp.text();
      console.warn(`Google Play consume response HTTP ${resp.status}: ${errText}`);
      return false;
    }
    return true;
  } catch (err) {
    console.warn("Google Play consume error:", err.message);
    return false;
  }
}

async function reportExternalTransactionToGooglePlay(packageName, externalTransactionToken, transactionId, amountPaise, currency = "INR") {
  try {
    const accessToken = await getGooglePlayAccessToken();
    const url = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${packageName}/externalTransactions?externalTransactionToken=${encodeURIComponent(externalTransactionToken)}`;
    const priceMicros = (Number(amountPaise) * 10000).toString();

    const resp = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify({
        transactionId,
        originalCost: { priceMicros, currency },
        transactionTime: new Date().toISOString(),
        userTaxAddress: { regionCode: "IN" }
      })
    });

    const resText = await resp.text();
    if (!resp.ok) {
      return { success: false, status: resp.status, error: resText };
    }
    return { success: true, response: resText };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

function getRuntimeHandlers() {
  initFirebase();
  return createHandlers({
    db: admin.firestore(),
    auth: admin.auth(),
    fieldValue: admin.firestore.FieldValue,
    getRazorpay,
    getImeiCheckApiKey: () => process.env.IMEICHECK_API_KEY || "",
    verifyGooglePlayPurchaseToken,
    consumeGooglePlayPurchaseToken,
    reportExternalTransactionToGooglePlay,
    packageName: APP_PACKAGE_NAME
  });
}

function bindRoute(paths, handlerName) {
  app.post(paths, async (req, res) => {
    try {
      const handlers = getRuntimeHandlers();
      return await handlers[handlerName](req, res);
    } catch (err) {
      console.error(`${handlerName} fatal error:`, err.message);
      return res.status(err.statusCode || 500).json({
        success: false,
        error: err.message || "Internal server error"
      });
    }
  });
}

bindRoute(["/create-order", "/createRazorpayOrder"], "createRazorpayOrder");
bindRoute(["/verify-payment", "/verifyRazorpayPayment"], "verifyRazorpayPayment");
bindRoute(["/verify-play-purchase", "/verifyGooglePlayPurchase"], "verifyGooglePlayPurchase");
bindRoute(["/report-external-transaction-start", "/reportExternalTransactionStart"], "reportExternalTransactionStart");
bindRoute(["/register-referral", "/register-referral-code", "/registerReferralCode"], "registerReferralCode");
bindRoute(["/redeem-referral", "/redeemReferral"], "redeemReferral");
bindRoute(["/activate-membership", "/activateMembership"], "activateMembership");
bindRoute(["/activate-promotion", "/activatePromotion"], "activatePromotion");
bindRoute(["/claim-reward", "/claimReward"], "claimReward");
bindRoute(["/spend-coins", "/spendCoins"], "spendCoins");
bindRoute(["/toggle-leaderboard-like", "/toggleLeaderboardLike"], "toggleLeaderboardLike");
bindRoute(["/imei-status", "/imeiStatus"], "getImeiStatus");
bindRoute(["/check-imei", "/checkImei"], "checkImei");
bindRoute(["/unlock-imei-ad", "/unlockImeiAd"], "unlockImeiAd");

app.post(["/razorpay-webhook", "/razorpayWebhook"], async (req, res) => {
  const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!webhookSecret) {
    console.warn("RAZORPAY_WEBHOOK_SECRET not configured, skipping webhook.");
    return res.status(200).json({ status: "ignored_no_secret" });
  }

  const signature = String(req.headers["x-razorpay-signature"] || "");
  const bodyStr = req.rawBody ? req.rawBody.toString("utf8") : JSON.stringify(req.body || {});
  const expectedSignature = crypto
    .createHmac("sha256", webhookSecret)
    .update(bodyStr)
    .digest("hex");

  const bufExpected = Buffer.from(expectedSignature, "utf8");
  const bufActual = Buffer.from(signature, "utf8");
  if (bufExpected.length !== bufActual.length || !crypto.timingSafeEqual(bufExpected, bufActual)) {
    console.error("Invalid Razorpay webhook signature");
    return res.status(400).send("Invalid signature");
  }

  const event = req.body?.event;
  if (event === "order.paid" || event === "payment.captured") {
    const payload = req.body?.payload || {};
    const payment = payload.payment?.entity;
    const orderId = payment?.order_id;
    const paymentId = payment?.id;

    if (orderId && paymentId) {
      try {
        initFirebase();
        const db = admin.firestore();
        const { buildLeaderboardCoinUpdates } = require("./payment-core");

        await db.runTransaction(async (transaction) => {
          const orderRef = db.collection("razorpay_orders").doc(orderId);
          const orderDoc = await transaction.get(orderRef);
          if (!orderDoc.exists || orderDoc.data().status === "verified") {
            return;
          }

          const orderData = orderDoc.data();
          const uid = orderData.uid;
          const coins = Number(orderData.coins || 0);
          if (!uid || coins <= 0) return;

          const userRef = db.collection("users").doc(uid);
          const walletRef = db.collection("coin_wallets").doc(uid);
          const memberRef = db.collection("registered_members").doc(uid);
          const lbRef = db.collection("leaderboard").doc(uid);
          const [userDoc, lbDoc] = await Promise.all([transaction.get(userRef), transaction.get(lbRef)]);

          const currentCoins = userDoc.exists ? Number(userDoc.data().coinBalance || 0) : 0;
          const updatedBalance = currentCoins + coins;
          const now = Date.now();

          transaction.update(orderRef, {
            status: "verified",
            paymentId,
            webhookReconciled: true,
            verifiedAt: admin.firestore.FieldValue.serverTimestamp()
          });

          transaction.set(userRef, {
            coinBalance: updatedBalance,
            coins: updatedBalance,
            lastWalletSync: now
          }, { merge: true });

          transaction.set(walletRef, {
            uid,
            balance: updatedBalance,
            coinBalance: updatedBalance,
            updatedAt: now
          }, { merge: true });

          transaction.set(memberRef, {
            coinBalance: updatedBalance,
            coins: updatedBalance,
            lastWalletSync: now
          }, { merge: true });

          const displayName = (userDoc.exists && (userDoc.data().displayName || userDoc.data().name)) || "";
          const userEmail = (userDoc.exists && userDoc.data().email) || "";
          transaction.set(lbRef, buildLeaderboardCoinUpdates(lbDoc, uid, coins, now, displayName), { merge: true });

          const txPayload = {
            id: paymentId,
            uid,
            amount: coins,
            type: "CREDIT",
            reason: `Purchased ${orderData.packageName} via Razorpay (Webhook Reconciled)`,
            gateway: "RAZORPAY",
            orderId,
            paymentId,
            status: "SUCCESS",
            balanceAfter: updatedBalance,
            externalTransactionToken: orderData.externalTransactionToken || null,
            timestamp: now
          };

          transaction.set(userRef.collection("coin_transactions").doc(paymentId), txPayload);
          transaction.set(db.collection("coin_transactions").doc(paymentId), txPayload);
          transaction.set(db.collection("razorpay_transactions").doc(paymentId), {
            ...txPayload,
            serverVerifiedAt: admin.firestore.FieldValue.serverTimestamp()
          });

          const notifId = `notif_rzp_wh_${paymentId}`;
          transaction.set(db.collection("admin_purchase_notifications").doc(notifId), {
            id: notifId,
            uid,
            userUid: uid,
            userDisplayName: displayName || "Store Owner",
            userEmail,
            itemId: orderData.packageId || "coin_pack",
            itemName: orderData.packageName || "Coin Pack",
            amountCoins: coins,
            amountInr: Number(orderData.amountInr || 0),
            paymentMethod: "RAZORPAY",
            durationText: "Instant Credit",
            purchaseTimestamp: now,
            activationTimestamp: now,
            expiryTimestamp: 0,
            status: "Active",
            isRead: false
          }, { merge: true });

          if (orderData.externalTransactionToken) {
            reportExternalTransactionToGooglePlay(
              APP_PACKAGE_NAME,
              orderData.externalTransactionToken,
              orderId,
              orderData.amountPaise || 4900
            ).catch(() => {});
          }
        });
      } catch (webhookErr) {
        console.error("Error reconciling Render webhook:", webhookErr.message);
      }
    }
  }

  return res.status(200).json({ status: "ok" });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Payment backend listening on ${PORT}`);
});
