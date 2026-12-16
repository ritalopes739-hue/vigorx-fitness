
const express = require("express");
const path = require("path");
const crypto = require("crypto");

const app = express();
const PORT = process.env.PORT || 3000;

// Configurações
app.use(express.json({ limit: "30kb" }));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, "public")));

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

// Catálogo oficial de kits
const kits = [
  [101, "VIGORX Iniciante", 104.90],
  [102, "VIGORX Força", 154.90],
  [103, "VIGORX Home", 184.90],
  [104, "VIGORX Cardio", 104.90],
  [105, "VIGORX Hidratação", 114.90],
  [106, "VIGORX Recovery", 144.90],
  [107, "VIGORX Nutrição", 89.90]
];

// Pedidos temporários em memória
const orders = new Map();

// Funções auxiliares
function cleanText(value, maxLength = 120) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, maxLength);
}

function validPhone(value) {
  const digits = String(value || "").replace(/\D/g, "");
  return digits.length >= 10 && digits.length <= 13;
}

function validEmail(value) {
  if (!value) return true;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function createOrderCode() {
  return "VX-" + crypto.randomBytes(5).toString("hex").toUpperCase();
}

// Status do servidor
app.get("/api/status", (req, res) => {
  res.json({
    loja: "VIGORX Fitness",
    status: "online",
    mensagem: "Servidor funcionando corretamente!",
    sistemaPedidos: "ativo",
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
        mensagem: "Confira os dados obrigatórios do cliente."
      });
    }

    if (!Array.isArray(items) || items.length === 0 || items.length > 37) {
      return res.status(400).json({
        sucesso: false,
        mensagem: "O carrinho está vazio ou contém itens inválidos."
      });
    }

    const catalog = new Map(
      [...products, ...kits].map(([id, name, price]) => [
        id,
        { id, name, price }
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

      const unitCents = Math.round(product.price * 100);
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

    if (totalCents <= 0) {
      return res.status(400).json({
        sucesso: false,
        mensagem: "O valor do pedido é inválido."
      });
    }

    const code = createOrderCode();

    const order = {
      code,
      status: "aguardando_pagamento",
      paymentStatus: "nao_iniciado",
      customer: {
        name,
        phone,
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
      createdAt: new Date().toISOString()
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

// Consultar pedido pelo código
app.get("/api/pedidos/:codigo", (req, res) => {
  const code = cleanText(req.params.codigo, 30).toUpperCase();
  const order = orders.get(code);

  if (!order) {
    return res.status(404).json({
      sucesso: false,
      mensagem: "Pedido não encontrado ou indisponível."
    });
  }

  // Não expor dados pessoais nesta consulta pública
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
      criadoEm: order.createdAt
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
