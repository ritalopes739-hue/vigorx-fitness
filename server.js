
const express = require("express");
const path = require("path");
const crypto = require("crypto");
const QRCode = require("qrcode");

const app = express();
const PORT = process.env.PORT || 3000;
const CASHINPAY_URL = "https://api.cashinpaybr.com/api/v1";

// Catálogo oficial de produtos
const products = [
  [1, "Creatina Monohidratada 100g", 39.90],
  [2, "Whey Protein Sachê", 14.90],
  [3, "Barra de Proteína", 9.90],
  [4, "Cápsulas de Cafeína", 34.90],
  [5, "Multivitamínico", 39.90],
  [6, "Beta-Alanina 100g", 59.90],
  [7, "Sachês de Eletrólitos", 24.90],
  [8, "Pasta de Amendoim 500g", 29.90],
  [9, "Shaker 600ml", 24.90],
  [10, "Squeeze 700ml", 29.90],
  [11, "Garrafa 2,2 Litros", 69.90],
  [12, "Toalha Fitness", 24.90],
  [13, "Luvas de Academia", 34.90],
  [14, "Straps de Musculação", 39.90],
  [15, "Munhequeiras", 24.90],
  [16, "Hand Grip Ajustável", 24.90],
  [17, "Cinturão de Musculação", 79.90],
  [18, "Joelheiras de Suporte", 39.90],
  [19, "Caneleiras com Peso", 69.90],
  [20, "Kit Mini Bands", 29.90],
  [21, "Kit Faixas Elásticas", 39.90],
  [22, "Corda de Pular", 29.90],
  [23, "Roda Abdominal", 49.90],
  [24, "Tapete de Yoga", 79.90],
  [25, "Pochete Esportiva", 29.90],
  [26, "Braçadeira para Celular", 39.90],
  [27, "Rolo de Liberação", 69.90],
  [28, "Bola de Massagem", 19.90],
  [29, "Fita Métrica Corporal", 14.90],
  [30, "Organizador de Cápsulas", 14.90]
];

const kits = [
  [101, "VIGORX Iniciante", 104.90],
  [102, "VIGORX Força", 154.90],
  [103, "VIGORX Home", 184.90],
  [104, "VIGORX Cardio", 104.90],
  [105, "VIGORX Hidratação", 114.90],
  [106, "VIGORX Recovery", 144.90],
  [107, "VIGORX Nutrição", 89.90]
];

// Armazenamento temporário em memória
const orders = new Map();
const processedWebhookEvents = new Set();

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

  return bufferA.length === bufferB.length &&
    crypto.timingSafeEqual(bufferA, bufferB);
}

// Webhook: recebe o corpo original antes do express.json()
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
      console.warn("Webhook VIGORX recebido com assinatura inválida.");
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
      return res.status(200).json({ received: true, duplicate: true });
    }

    if (eventName === "transaction.paid") {
      const receivedCents = toCents(event?.data?.amount?.value);
      const expectedCents = toCents(order.total);

      if (
        !Number.isSafeInteger(receivedCents) ||
        receivedCents !== expectedCents
      ) {
        console.error("Valor do webhook não corresponde ao pedido:", transactionId);
        return res.status(400).json({ received: false });
      }

      order.status = "pago";
      order.paymentStatus = "paid";
      order.paidAt = cleanText(event?.data?.paid_at, 80) ||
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
      return res.status(200).json({ received: true, ignored: true });
    }

    processedWebhookEvents.add(eventKey);

    return res.status(200).json({ received: true });
  }
);

// JSON normal para as demais rotas
app.use(express.json({ limit: "30kb" }));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, "public")));

// Status do servidor
app.get("/api/status", (req, res) => {
  res.json({
    loja: "VIGORX Fitness",
    status: "online",
    mensagem: "Servidor funcionando corretamente!",
    sistemaPedidos: "ativo",
    pagamentos: process.env.CASHINPAY_API_KEY
      ? "chave_configurada"
      : "chave_ausente",
    webhook: process.env.CASHINPAY_WEBHOOK_SECRET
      ? "segredo_configurado"
      : "aguardando_configuracao",
    armazenamento: "temporario_em_memoria"
  });
});

// Receber e registrar pedido
app.post("/api/pedidos", (req, res) => {
  try {
    const customer = req.body?.customer;
    const items = req.body?.items;

    if (!customer || typeof customer !== "object" || Array.isArray(customer)) {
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
      !name || name.length < 3 ||
      !validPhone(phone) ||
      !validEmail(email) ||
      !/^\d{5}-?\d{3}$/.test(zip) ||
      !/^[A-Z]{2}$/.test(state) ||
      !street || !number ||
      !neighborhood || !city
    ) {
      return res.status(400).json({
        sucesso: false,
        mensagem: "Confira os dados obrigatórios. Informe também um e-mail válido."
      });
    }

    if (!Array.isArray(items) || items.length === 0 || items.length > 37) {
      return res.status(400).json({
        sucesso: false,
        mensagem: "O carrinho está vazio ou contém itens inválidos."
      });
    }

    const catalog = new Map(
      [...products, ...kits].map(([id, itemName, price]) => [
        id,
        { id, name: itemName, price }
      ])
    );

    const orderItems = [];
    const usedIds = new Set();
    let totalCents = 0;

    for (const entry of items) {
      const id = Number(entry?.id);
      const qty = Number(entry?.qty);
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
      const unitCents = toCents(product.price);
      const subtotalCents = unitCents * qty;

      if (!Number.isSafeInteger(subtotalCents)) {
        return res.status(400).json({
          sucesso: false,
          mensagem: "Quantidade inválida."
        });
      }

      totalCents += subtotalCents;

      if (!Number.isSafeInteger(totalCents)) {
        return res.status(400).json({
          sucesso: false,
          mensagem: "Valor total inválido."
        });
      }

      orderItems.push({
        id,
        name: product.name,
        quantity: qty,
        unitPrice: unitCents / 100,
        subtotal: subtotalCents / 100
      });
    }

    if (totalCents < 500 || totalCents > 1000000) {
      return res.status(400).json({
        sucesso: false,
        mensagem: "O PIX deve ter valor entre R$ 5,00 e R$ 10.000,00."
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
      total: totalCents / 100,
      createdAt: new Date().toISOString(),
      payment: null
    };

    orders.set(code, order);

    console.log("Novo pedido VIGORX:", code, order.total);

    return res.status(201).json({
      sucesso: true,
      mensagem: "Pedido recebido pelo servidor.",
      pedido: {
        codigo: order.code,
        status: order.status,
        total: order.total,
        criadoEm: order.createdAt
      }
    });

  } catch (error) {
    console.error("Erro ao registrar pedido:", error);

    return res.status(500).json({
      sucesso: false,
      mensagem: "Não foi possível registrar o pedido."
    });
  }
});

// Criar ou recuperar cobrança PIX de um pedido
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

  if (order.payment?.copyPaste && order.payment?.qrCode) {
    return res.json({
      sucesso: true,
      pagamento: {
        status: order.paymentStatus,
        qrCode: order.payment.qrCode,
        copiaECola: order.payment.copyPaste
      }
    });
  }

  const apiKey = process.env.CASHINPAY_API_KEY;

  if (!apiKey) {
    return res.status(503).json({
      sucesso: false,
      mensagem: "A integração de pagamento ainda não está configurada."
    });
  }

  const transactionId = "VIGORX-" + order.code;

  try {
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
            headers: { "Authorization": `Bearer ${apiKey}` },
            signal: lookupController.signal
          }
        );

        result = await lookup.json();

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
        result?.error?.code || "sem código"
      );

      if (apiResponse.status === 401 || apiResponse.status === 403) {
        return res.status(502).json({
          sucesso: false,
          mensagem: "A CashinPay recusou a chave ou a permissão da integração. Verifique a chave da conta principal e suas permissões."
        });
      }

      return res.status(502).json({
        sucesso: false,
        mensagem: apiMessage || "A CashinPay não conseguiu criar o PIX. Tente novamente."
      });
    }

    const data = result?.data;
    const qrCode = data?.pix?.qrcode;
    const copyPaste = data?.pix?.copy_paste;

    if (!data || !qrCode || !copyPaste) {
      console.error("Resposta CashinPay sem dados PIX esperados.");

      return res.status(502).json({
        sucesso: false,
        mensagem: "A cobrança foi consultada, mas a CashinPay não retornou os dados do PIX esperados."
      });
    }

    const returnedAmount = Number(data?.amount?.value);

    if (
      Number.isFinite(returnedAmount) &&
      toCents(returnedAmount) !== toCents(order.total)
    ) {
      console.error("Valor retornado pela CashinPay não corresponde ao pedido.");

      return res.status(502).json({
        sucesso: false,
        mensagem: "O valor retornado pela operadora não corresponde ao pedido. Não efetue o pagamento."
      });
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

    console.log("PIX VIGORX criado:", order.code);

    return res.status(201).json({
      sucesso: true,
      pagamento: {
        status: order.paymentStatus,
        qrCode,
        copiaECola: copyPaste
      }
    });

  } catch (error) {
    console.error("Falha ao criar PIX:", error.name || "Erro");

    return res.status(502).json({
      sucesso: false,
      mensagem: error.name === "AbortError"
        ? "A solicitação à CashinPay demorou demais. Consulte o pedido antes de tentar novamente."
        : "Não foi possível gerar o PIX agora. Tente novamente em instantes."
    });
  }
});

// NOVA ROTA: gerar e entregar a imagem PNG do QR Code
// Não cria cobrança e não chama a CashinPay.
app.get("/api/pedidos/:codigo/qr", async (req, res) => {
  const code = cleanText(req.params.codigo, 30).toUpperCase();
  const order = orders.get(code);

  if (!order) {
    return res.status(404).json({
      sucesso: false,
      mensagem: "Pedido não encontrado ou indisponível."
    });
  }

  const pixPayload = order.payment?.qrCode || order.payment?.copyPaste;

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
    console.error("Erro ao gerar imagem do QR Code:", error.message);

    return res.status(500).json({
      sucesso: false,
      mensagem: "Não foi possível gerar a imagem do QR Code."
    });
  }
});

// Consultar pedido pelo código, sem expor dados pessoais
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
      codigo: order.code,
      status: order.status,
      paymentStatus: order.paymentStatus,
      total: order.total,
      quantidadeItens: order.items.reduce(
        (sum, item) => sum + item.quantity, 0
      ),
      criadoEm: order.createdAt,
      pagoEm: order.paidAt || null
    }
  });
});

// Página principal
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// Inicialização
app.listen(PORT, "0.0.0.0", () => {
  console.log(`VIGORX funcionando na porta ${PORT}`);
});
