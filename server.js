
const express = require("express");
const path = require("path");
const crypto = require("crypto");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: "100kb" }));
app.use(express.urlencoded({ extended: true }));

app.use(express.static(path.join(__dirname, "public")));

const orders = new Map();

function cleanText(value, maxLength = 150) {
  return String(value || "")
    .trim()
    .replace(/[<>]/g, "")
    .slice(0, maxLength);
}

function createOrderCode() {
  return "VX-" + crypto.randomBytes(5).toString("hex").toUpperCase();
}

app.get("/api/status", (req, res) => {
  res.json({
    loja: "VIGORX Fitness",
    status: "online"
  });
});

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// REGISTRO DO PEDIDO
app.post("/api/pedidos", (req, res) => {
  try {
    const customer = req.body.customer;
    const items = req.body.items;

    if (!customer || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({
        sucesso: false,
        mensagem: "Dados do pedido incompletos."
      });
    }

    const requiredFields = [
      "name", "phone", "email", "zip", "state",
      "street", "number", "neighborhood", "city"
    ];

    for (const field of requiredFields) {
      if (!cleanText(customer[field])) {
        return res.status(400).json({
          sucesso: false,
          mensagem: "Preencha corretamente os dados de entrega."
        });
      }
    }

    const safeItems = items.map(item => ({
      id: Number(item.id),
      qty: Number(item.qty)
    }));

    if (safeItems.some(item =>
      !Number.isInteger(item.id) ||
      !Number.isInteger(item.qty) ||
      item.id <= 0 ||
      item.qty <= 0 ||
      item.qty > 999
    )) {
      return res.status(400).json({
        sucesso: false,
        mensagem: "Itens do pedido inválidos."
      });
    }

    const codigo = createOrderCode();

    const order = {
      codigo,
      customer: {
        name: cleanText(customer.name, 100),
        phone: cleanText(customer.phone, 20),
        email: cleanText(customer.email, 120),
        zip: cleanText(customer.zip, 9),
        state: cleanText(customer.state, 2),
        street: cleanText(customer.street, 120),
        number: cleanText(customer.number, 15),
        complement: cleanText(customer.complement, 80),
        neighborhood: cleanText(customer.neighborhood, 80),
        city: cleanText(customer.city, 80),
        reference: cleanText(customer.reference, 250)
      },
      items: safeItems,
      status: "aguardando_pagamento",
      paymentStatus: "pending",
      payment: null,
      criadoEm: new Date().toISOString()
    };

    orders.set(codigo, order);

    console.log("Novo pedido VIGORX:", codigo);

    return res.status(201).json({
      sucesso: true,
      pedido: {
        codigo,
        status: order.status
      }
    });

  } catch (error) {
    console.error("Erro ao registrar pedido:", error);

    return res.status(500).json({
      sucesso: false,
      mensagem: "Erro interno ao registrar pedido."
    });
  }
});

// CONSULTA DO PEDIDO
app.get("/api/pedidos/:codigo", (req, res) => {
  const codigo = cleanText(req.params.codigo, 30).toUpperCase();
  const order = orders.get(codigo);

  if (!order) {
    return res.status(404).json({
      sucesso: false,
      mensagem: "Pedido não encontrado."
    });
  }

  return res.json({
    sucesso: true,
    pedido: {
      codigo: order.codigo,
      status: order.status,
      paymentStatus: order.paymentStatus,
      total: order.total || 0,
      pagoEm: order.pagoEm || null
    }
  });
});

// PAGAMENTO PIX
// A integração CashinPay original precisa ser restaurada.
// Não criar cobranças falsas ou simular pagamentos.
app.post("/api/pedidos/:codigo/pagamento", (req, res) => {
  const codigo = cleanText(req.params.codigo, 30).toUpperCase();
  const order = orders.get(codigo);

  if (!order) {
    return res.status(404).json({
      sucesso: false,
      mensagem: "Pedido não encontrado."
    });
  }

  return res.status(503).json({
    sucesso: false,
    mensagem: "A integração de pagamento PIX está temporariamente em restauração. Seu pedido foi registrado, mas nenhuma cobrança foi criada."
  });
});

// ROTA DE SEGURANÇA PARA ENDEREÇOS NÃO ENCONTRADOS
app.use((req, res) => {
  res.status(404).json({
    sucesso: false,
    mensagem: "Rota não encontrada."
  });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`VIGORX funcionando na porta ${PORT}`);
});
