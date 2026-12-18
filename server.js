
const express = require("express");
const path = require("path");
const crypto = require("crypto");
const QRCode = require("qrcode");

const app = express();
const PORT = process.env.PORT || 3000;
const CASHINPAY_URL = "https://api.cashinpaybr.com/api/v1";

// =====================================================
// CONFIGURAÇÕES DA VIGORX
// =====================================================

const PROMO_DURATION_MS = 10 * 60 * 1000;
const PROMO_DISCOUNT_CENTS = 19999;
const PROMO_PRODUCT_IDS = [1, 2, 3];
const PROMO_PRODUCT_ID_SET = new Set(PROMO_PRODUCT_IDS);

const PROMO_COOKIE_NAME = "vigorx_promo";
const PROMO_COOKIE_MAX_AGE = 30 * 24 * 60 * 60 * 1000;

const PROMO_SECRET =
  process.env.PROMO_SESSION_SECRET ||
  process.env.CASHINPAY_API_KEY ||
  process.env.CASHINPAY_WEBHOOK_SECRET ||
  "VIGORX-PROMO-SECRET-TROCAR-EM-PRODUCAO-2026";

const products = [
  [1, "Patinete GM5 P5-WJ", 1199.99],
  [2, "Patinete KORR XM-PRO 500W", 1199.99],
  [3, "Patinete Colli E-Flow 350W", 1199.99],
  [4, "Triciclo elétrico infantil Move Baby", 699.90],
  [5, "Triciclo Drift Turbo Twister 36V", 919.92]
];

const catalog = new Map(
  products.map(([id, name, price]) => [
    id,
    { id, name, price }
  ])
);

// Armazenamento temporário em memória.
const orders = new Map();
const processedWebhookEvents = new Set();

// Evita duas solicitações simultâneas de PIX para o mesmo pedido.
const paymentRequests = new Map();

// =====================================================
// FUNÇÕES AUXILIARES
// =====================================================

function cleanText(value, maxLength = 120) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, maxLength);
}

function validPhone(value) {
  const digits = String(value || "").replace(/\D/g, "");
  return digits.length >= 10 && digits.length <= 13;
}

function validEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function createOrderCode() {
  return "VX-" + crypto.randomBytes(5).toString("hex").toUpperCase();
}

function toCents(value) {
  return Math.round(Number(value) * 100);
}

function moneyFromCents(cents) {
  return cents / 100;
}

function safeEqualHex(a, b) {
  if (
    typeof a !== "string" ||
    typeof b !== "string" ||
    !/^[a-f0-9]{64}$/i.test(a) ||
    !/^[a-f0-9]{64}$/i.test(b)
  ) {
    return false;
  }

  const bufferA = Buffer.from(a, "hex");
  const bufferB = Buffer.from(b, "hex");

  return (
    bufferA.length === bufferB.length &&
    crypto.timingSafeEqual(bufferA, bufferB)
  );
}

function orderSummary(order) {
  return {
    codigo: order.code,
    status: order.status,
    paymentStatus: order.paymentStatus,
    subtotal: order.subtotal,
    desconto: order.discount,
    total: order.total,
    promocaoAplicada: order.promotion.applied,
    criadoEm: order.createdAt
  };
}

function paymentResponse(order) {
  return {
    sucesso: true,
    pagamento: {
      status: order.paymentStatus,
      qrCode: order.payment.qrCode,
      copiaECola: order.payment.copyPaste,
      amount: order.total
    }
  };
}

// =====================================================
// PROMOÇÃO POR VISITANTE — COOKIE ASSINADO
// =====================================================

function signPromoPayload(payload) {
  return crypto
    .createHmac("sha256", PROMO_SECRET)
    .update(payload)
    .digest("hex");
}

function readCookie(req, name) {
  const cookieHeader = req.headers.cookie || "";
  const cookies = cookieHeader.split(";");

  for (const cookie of cookies) {
    const separator = cookie.indexOf("=");

    if (separator === -1) continue;

    const key = cookie.slice(0, separator).trim();
    const value = cookie.slice(separator + 1).trim();

    if (key === name) {
      try {
        return decodeURIComponent(value);
      } catch (error) {
        return null;
      }
    }
  }

  return null;
}

function createPromoCookie(res) {
  const now = Date.now();

  const session = {
    startedAt: now,
    expiresAt: now + PROMO_DURATION_MS,
    nonce: crypto.randomBytes(16).toString("hex")
  };

  const payload = Buffer
    .from(JSON.stringify(session))
    .toString("base64url");

  const signature = signPromoPayload(payload);
  const cookieValue = `${payload}.${signature}`;

  const secure = process.env.NODE_ENV === "production"
    ? "; Secure"
    : "";

  res.append(
    "Set-Cookie",
    `${PROMO_COOKIE_NAME}=${encodeURIComponent(cookieValue)}; Max-Age=${Math.floor(PROMO_COOKIE_MAX_AGE / 1000)}; Path=/; HttpOnly; SameSite=Lax${secure}`
  );

  return session;
}

function getPromoSession(req, res) {
  const cookieValue = readCookie(req, PROMO_COOKIE_NAME);

  if (cookieValue) {
    const parts = cookieValue.split(".");

    if (parts.length === 2) {
      const [payload, signature] = parts;
      const expectedSignature = signPromoPayload(payload);

      const validSignature = safeEqualHex(
        signature,
        expectedSignature
      );

      if (validSignature) {
        try {
          const session = JSON.parse(
            Buffer.from(payload, "base64url").toString("utf8")
          );

          const validSession =
            Number.isSafeInteger(session.startedAt) &&
            Number.isSafeInteger(session.expiresAt) &&
            typeof session.nonce === "string" &&
            session.expiresAt - session.startedAt === PROMO_DURATION_MS &&
            session.startedAt <= Date.now() + 60000;

          if (validSession) {
            return session;
          }
        } catch (error) {
          // Cookie inválido: será substituído.
        }
      }
    }
  }

  return createPromoCookie(res);
}

function getPromoStatus(session) {
  const now = Date.now();
  const active = now < session.expiresAt;

  return {
    active,
    startedAt: session.startedAt,
    expiresAt: session.expiresAt,
    serverTime: now,
    remainingMs: active
      ? Math.max(0, session.expiresAt - now)
      : 0,
    discountCents: PROMO_DISCOUNT_CENTS,
    productIds: PROMO_PRODUCT_IDS
  };
}

app.get("/api/promocao", (req, res) => {
  const session = getPromoSession(req, res);
  const promo = getPromoStatus(session);

  res.set("Cache-Control", "no-store");

  return res.json({
    sucesso: true,
    promocao: promo
  });
});

// =====================================================
// WEBHOOK CASHINPAY
// =====================================================

app.post(
  "/api/cashinpay/webhook",
  express.raw({ type: "application/json", limit: "100kb" }),
  (req, res) => {
    const secret = process.env.CASHINPAY_WEBHOOK_SECRET;
    const signature = req.get("X-CashinPay-Signature");

    if (!secret) {
      console.error("Segredo do webhook VIGORX não configurado.");
      return res.status(500).json({ received: false });
    }

    if (!Buffer.isBuffer(req.body) || !signature) {
      return res.status(401).json({ received: false });
    }

    const expected = crypto
      .createHmac("sha256", secret)
      .update(req.body)
      .digest("hex");

    if (!safeEqualHex(expected, signature)) {
      console.warn("Webhook VIGORX com assinatura inválida.");
      return res.status(401).json({ received: false });
    }

    let event;

    try {
      event = JSON.parse(req.body.toString("utf8"));
    } catch (error) {
      return res.status(400).json({ received: false });
    }

    const eventName = cleanText(event?.event, 80);
    const transactionId = cleanText(event?.data?.id, 100);

    if (!transactionId) {
      return res.status(400).json({ received: false });
    }

    const order = [...orders.values()].find(
      item => item.payment?.transactionId === transactionId
    );

    if (!order) {
      console.warn("Webhook sem pedido correspondente:", transactionId);
      return res.status(404).json({ received: false });
    }

    const eventKey = [
      event?.webhook_id || "sem-id",
      eventName,
      transactionId,
      event?.timestamp || ""
    ].join(":");

    if (processedWebhookEvents.has(eventKey)) {
      return res.status(200).json({
        received: true,
        duplicate: true
      });
    }

    if (eventName === "transaction.paid") {
      const receivedCents = toCents(event?.data?.amount?.value);
      const expectedCents = toCents(order.total);

      if (
        !Number.isSafeInteger(receivedCents) ||
        receivedCents !== expectedCents
      ) {
        console.error(
          "Valor do webhook não corresponde ao pedido:",
          transactionId
        );

        return res.status(400).json({ received: false });
      }

      order.status = "pago";
      order.paymentStatus = "paid";
      order.paidAt =
        cleanText(event?.data?.paid_at, 80) ||
        new Date().toISOString();

      console.log("Pagamento VIGORX confirmado:", order.code);

    } else if (eventName === "transaction.expired") {
      if (order.paymentStatus !== "paid") {
        order.status = "pix_expirado";
        order.paymentStatus = "expired";
      }

      console.log("PIX VIGORX expirado:", order.code);

    } else if (eventName === "transaction.pending") {
      if (order.paymentStatus !== "paid") {
        order.status = "aguardando_pagamento";
        order.paymentStatus = "pending";
      }

    } else {
      return res.status(200).json({
        received: true,
        ignored: true
      });
    }

    processedWebhookEvents.add(eventKey);

    return res.status(200).json({ received: true });
  }
);

// =====================================================
// MIDDLEWARES
// =====================================================

app.use(express.json({ limit: "30kb" }));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, "public")));

// =====================================================
// STATUS DO SERVIDOR
// =====================================================

app.get("/api/status", (req, res) => {
  res.json({
    loja: "VIGORX Mobilidade Elétrica",
    status: "online",
    mensagem: "Servidor funcionando corretamente!",
    sistemaPedidos: "ativo",
    pagamentos: process.env.CASHINPAY_API_KEY
      ? "chave_configurada"
      : "chave_ausente",
    webhook: process.env.CASHINPAY_WEBHOOK_SECRET
      ? "segredo_configurado"
      : "aguardando_configuracao",
    promocao: "10_minutos_por_visitante",
    produtosPromocionais: PROMO_PRODUCT_IDS,
    armazenamento: "temporario_em_memoria"
  });
});

// =====================================================
// REGISTRAR PEDIDO
// =====================================================

app.post("/api/pedidos", (req, res) => {
  try {
    const customer = req.body?.customer;
    const items = req.body?.items;

    if (
      !customer ||
      typeof customer !== "object" ||
      Array.isArray(customer)
    ) {
      return res.status(400).json({
        sucesso: false,
        mensagem: "Dados do cliente inválidos."
      });
    }

    const name = cleanText(customer.name, 100);
    const phone = cleanText(customer.phone, 20);
    const email = cleanText(customer.email, 120);
    const zip = cleanText(customer.zip, 9);
    const state = cleanText(customer.state, 2).toUpperCase();
    const street = cleanText(customer.street, 120);
    const number = cleanText(customer.number, 15);
    const complement = cleanText(customer.complement, 80);
    const neighborhood = cleanText(customer.neighborhood, 80);
    const city = cleanText(customer.city, 80);
    const reference = cleanText(customer.reference, 250);

    if (
      !name ||
      name.length < 3 ||
      !validPhone(phone) ||
      !validEmail(email) ||
      !/^\d{5}-?\d{3}$/.test(zip) ||
      !/^[A-Z]{2}$/.test(state) ||
      !street ||
      !number ||
      !neighborhood ||
      !city
    ) {
      return res.status(400).json({
        sucesso: false,
        mensagem: "Confira os dados obrigatórios. Informe também um e-mail válido."
      });
    }

    if (!Array.isArray(items) || items.length === 0 || items.length > 5) {
      return res.status(400).json({
        sucesso: false,
        mensagem: "O carrinho está vazio ou contém itens inválidos."
      });
    }

    const promoSession = getPromoSession(req, res);
    const promo = getPromoStatus(promoSession);

    const orderItems = [];
    const usedIds = new Set();

    let subtotalCents = 0;
    let discountCents = 0;

    for (const entry of items) {
      const id = Number(entry?.id);

      // Aceita os dois formatos enviados pelo frontend.
      const qty = Number(entry?.qty ?? entry?.quantity);

      const product = catalog.get(id);

      if (
        !product ||
        !Number.isInteger(qty) ||
        qty < 1 ||
        qty > 999 ||
        usedIds.has(id)
      ) {
        return res.status(400).json({
          sucesso: false,
          mensagem: "Um ou mais itens do carrinho são inválidos."
        });
      }

      usedIds.add(id);

      const originalUnitCents = toCents(product.price);
      const isPromoProduct = PROMO_PRODUCT_ID_SET.has(id);

      const itemDiscountCents =
        isPromoProduct && promo.active
          ? PROMO_DISCOUNT_CENTS * qty
          : 0;

      const finalUnitCents =
        isPromoProduct && promo.active
          ? originalUnitCents - PROMO_DISCOUNT_CENTS
          : originalUnitCents;

      const itemSubtotalCents = originalUnitCents * qty;
      const finalSubtotalCents = finalUnitCents * qty;

      if (
        !Number.isSafeInteger(itemSubtotalCents) ||
        !Number.isSafeInteger(finalSubtotalCents) ||
        !Number.isSafeInteger(itemDiscountCents) ||
        finalUnitCents <= 0
      ) {
        return res.status(400).json({
          sucesso: false,
          mensagem: "Quantidade ou valor inválido."
        });
      }

      subtotalCents += itemSubtotalCents;
      discountCents += itemDiscountCents;

      orderItems.push({
        id,
        name: product.name,
        quantity: qty,
        originalUnitPrice: moneyFromCents(originalUnitCents),
        unitPrice: moneyFromCents(finalUnitCents),
        originalSubtotal: moneyFromCents(itemSubtotalCents),
        discount: moneyFromCents(itemDiscountCents),
        subtotal: moneyFromCents(finalSubtotalCents)
      });
    }

    const totalCents = subtotalCents - discountCents;

    if (
      !Number.isSafeInteger(totalCents) ||
      totalCents < 500 ||
      totalCents > 1000000
    ) {
      return res.status(400).json({
        sucesso: false,
        mensagem: "O PIX deve ter valor entre R$ 5,00 e R$ 10.000,00."
      });
    }

    const promoExpected = req.body?.promoExpected === true;

    if (promoExpected && !promo.active) {
      return res.status(409).json({
        sucesso: false,
        promocaoExpirada: true,
        mensagem: "O prazo da promoção terminou. O desconto foi retirado. Confira o novo valor antes de confirmar seu pedido.",
        promocao: promo,
        resumo: {
          subtotal: moneyFromCents(subtotalCents),
          desconto: moneyFromCents(discountCents),
          total: moneyFromCents(totalCents)
        }
      });
    }

    const code = createOrderCode();

    const order = {
      code,
      status: "aguardando_pagamento",
      paymentStatus: "nao_iniciado",

      customer: {
        name,
        phone: phone.replace(/\D/g, ""),
        email,
        zip,
        state,
        street,
        number,
        complement,
        neighborhood,
        city,
        reference
      },

      items: orderItems,

      subtotal: moneyFromCents(subtotalCents),
      discount: moneyFromCents(discountCents),
      total: moneyFromCents(totalCents),

      promotion: {
        applied: discountCents > 0,
        productIds: PROMO_PRODUCT_IDS,
        discountPerUnit: moneyFromCents(PROMO_DISCOUNT_CENTS),
        expiresAt: promo.expiresAt
      },

      createdAt: new Date().toISOString(),
      payment: null
    };

    orders.set(code, order);

    console.log(
      "Novo pedido VIGORX:",
      code,
      "Subtotal:",
      order.subtotal,
      "Desconto:",
      order.discount,
      "Total:",
      order.total
    );

    return res.status(201).json({
      sucesso: true,
      mensagem: "Pedido recebido pelo servidor.",

      // Compatibilidade com o HTML.
      orderCode: code,
      orderId: code,
      total: order.total,

      pedido: {
        codigo: order.code,
        status: order.status,
        subtotal: order.subtotal,
        desconto: order.discount,
        total: order.total,
        promocaoAplicada: order.promotion.applied,
        criadoEm: order.createdAt
      }
    });

  } catch (error) {
    console.error(
      "Erro ao registrar pedido:",
      error.name,
      error.message
    );

    return res.status(500).json({
      sucesso: false,
      mensagem: "Não foi possível registrar o pedido."
    });
  }
});

// =====================================================
// CRIAR OU RECUPERAR COBRANÇA PIX
// =====================================================

app.post("/api/pedidos/:codigo/pagamento", async (req, res) => {
  const code = cleanText(req.params.codigo, 30).toUpperCase();
  const order = orders.get(code);

  if (!order) {
    return res.status(404).json({
      sucesso: false,
      mensagem: "Pedido não encontrado ou indisponível."
    });
  }

  if (order.paymentStatus === "paid") {
    return res.status(409).json({
      sucesso: false,
      mensagem: "Este pedido já consta como pago."
    });
  }

  // Se já existe PIX, reutiliza a mesma cobrança.
  if (order.payment?.copyPaste && order.payment?.qrCode) {
    return res.json(paymentResponse(order));
  }

  // Evita duas chamadas simultâneas para o mesmo pedido.
  if (paymentRequests.has(code)) {
    try {
      await paymentRequests.get(code);

      if (order.payment?.copyPaste && order.payment?.qrCode) {
        return res.json(paymentResponse(order));
      }
    } catch (error) {
      // A primeira tentativa falhou. A rota poderá tentar novamente.
    }

    if (paymentRequests.has(code)) {
      return res.status(503).json({
        sucesso: false,
        mensagem: "A geração do PIX ainda está sendo processada. Aguarde alguns instantes e consulte novamente."
      });
    }
  }

  const apiKey = process.env.CASHINPAY_API_KEY;

  if (!apiKey) {
    return res.status(503).json({
      sucesso: false,
      mensagem: "A integração de pagamento ainda não está configurada."
    });
  }

  const transactionId = "VIGORX-" + order.code;

  const paymentPromise = (async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30000);

    let apiResponse;

    try {
      apiResponse = await fetch(`${CASHINPAY_URL}/transactions`, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${apiKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          amount: order.total,
          transaction_id: transactionId,
          description: `Pedido VIGORX ${order.code}`,
          customer: {
            name: order.customer.name,
            email: order.customer.email,
            phone: order.customer.phone
          }
        }),
        signal: controller.signal
      });

    } finally {
      clearTimeout(timeout);
    }

    let result = {};

    try {
      result = await apiResponse.json();
    } catch (error) {
      throw new Error("A CashinPay retornou uma resposta inválida.");
    }

    // Recupera uma cobrança existente em caso de conflito.
    if (apiResponse.status === 409) {
      const lookupController = new AbortController();

      const lookupTimeout = setTimeout(
        () => lookupController.abort(),
        30000
      );

      try {
        const lookup = await fetch(
          `${CASHINPAY_URL}/transactions/${encodeURIComponent(transactionId)}`,
          {
            headers: {
              "Authorization": `Bearer ${apiKey}`
            },
            signal: lookupController.signal
          }
        );

        try {
          result = await lookup.json();
        } catch (error) {
          throw new Error("Não foi possível interpretar a cobrança existente.");
        }

        if (!lookup.ok) {
          throw new Error("Não foi possível recuperar a cobrança existente.");
        }

      } finally {
        clearTimeout(lookupTimeout);
      }

    } else if (!apiResponse.ok) {
      const apiMessage = cleanText(
        result?.error?.message || result?.message,
        220
      );

      console.error(
        "Erro CashinPay:",
        apiResponse.status,
        result?.error?.code || "sem código",
        apiMessage || "sem mensagem"
      );

      const error = new Error(
        apiMessage || "A CashinPay não conseguiu criar o PIX."
      );

      error.statusCode = apiResponse.status;
      throw error;
    }

    const data = result?.data;
    const qrCode = data?.pix?.qrcode;
    const copyPaste = data?.pix?.copy_paste;

    if (!data || !qrCode || !copyPaste) {
      console.error(
        "Resposta CashinPay sem dados PIX esperados."
      );

      throw new Error(
        "A CashinPay não retornou os dados do PIX esperados."
      );
    }

    const returnedAmount = Number(data?.amount?.value);

    if (
      Number.isFinite(returnedAmount) &&
      toCents(returnedAmount) !== toCents(order.total)
    ) {
      throw new Error(
        "O valor retornado pela CashinPay não corresponde ao pedido."
      );
    }

    order.payment = {
      transactionId,
      qrCode,
      copyPaste,
      createdAt: new Date().toISOString()
    };

    order.paymentStatus = data.status || "pending";

    order.status = data.status === "paid"
      ? "pago"
      : "aguardando_pagamento";

    if (data.status === "paid") {
      order.paidAt = new Date().toISOString();
    }

    console.log("PIX VIGORX criado:", order.code, order.total);

    return order;
  })();

  paymentRequests.set(code, paymentPromise);

  try {
    await paymentPromise;

    return res.status(201).json(paymentResponse(order));

  } catch (error) {
    console.error(
      "Falha ao criar PIX:",
      error.name || "Erro",
      error.message || "Sem detalhes"
    );

    if (error.statusCode === 401 || error.statusCode === 403) {
      return res.status(502).json({
        sucesso: false,
        mensagem: "A CashinPay recusou a chave ou a permissão da integração. Verifique as configurações da conta."
      });
    }

    return res.status(502).json({
      sucesso: false,
      mensagem: error.name === "AbortError"
        ? "A solicitação à CashinPay demorou demais. Consulte o pedido antes de tentar novamente."
        : cleanText(error.message, 220) ||
          "Não foi possível gerar o PIX agora. Tente novamente em instantes."
    });

  } finally {
    paymentRequests.delete(code);
  }
});

// =====================================================
// IMAGEM PNG DO QR CODE
// =====================================================

app.get("/api/pedidos/:codigo/qr", async (req, res) => {
  const code = cleanText(req.params.codigo, 30).toUpperCase();
  const order = orders.get(code);

  if (!order) {
    return res.status(404).json({
      sucesso: false,
      mensagem: "Pedido não encontrado ou indisponível."
    });
  }

  const pixPayload =
    order.payment?.qrCode ||
    order.payment?.copyPaste;

  if (!pixPayload) {
    return res.status(404).json({
      sucesso: false,
      mensagem: "O QR Code ainda não está disponível para este pedido."
    });
  }

  try {
    const imageBuffer = await QRCode.toBuffer(pixPayload, {
      type: "png",
      width: 300,
      margin: 3,
      errorCorrectionLevel: "M",
      color: {
        dark: "#000000",
        light: "#FFFFFF"
      }
    });

    res.set({
      "Content-Type": "image/png",
      "Cache-Control": "no-store, no-cache, must-revalidate, private",
      "X-Content-Type-Options": "nosniff"
    });

    return res.status(200).send(imageBuffer);

  } catch (error) {
    console.error(
      "Erro ao gerar imagem do QR Code:",
      error.message
    );

    return res.status(500).json({
      sucesso: false,
      mensagem: "Não foi possível gerar a imagem do QR Code."
    });
  }
});

// =====================================================
// CONSULTAR PEDIDO
// =====================================================

app.get("/api/pedidos/:codigo", (req, res) => {
  const code = cleanText(req.params.codigo, 30).toUpperCase();
  const order = orders.get(code);

  if (!order) {
    return res.status(404).json({
      sucesso: false,
      mensagem: "Pedido não encontrado ou indisponível."
    });
  }

  return res.json({
    sucesso: true,
    pedido: {
      ...orderSummary(order),
      quantidadeItens: order.items.reduce(
        (sum, item) => sum + item.quantity,
        0
      ),
      pagoEm: order.paidAt || null
    }
  });
});

// =====================================================
// PÁGINA PRINCIPAL
// =====================================================

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// =====================================================
// INICIALIZAÇÃO
// =====================================================

app.listen(PORT, "0.0.0.0", () => {
  console.log(`VIGORX funcionando na porta ${PORT}`);
});
