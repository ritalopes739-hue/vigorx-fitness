
const express = require("express");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;

// Configurações básicas
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Arquivos públicos da loja
app.use(express.static(path.join(__dirname, "public")));

// Rota principal
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// Rota de verificação do servidor
app.get("/api/status", (req, res) => {
  res.json({
    loja: "VIGORX Fitness",
    status: "online",
    mensagem: "Servidor funcionando corretamente!"
  });
});

// Inicialização
app.listen(PORT, "0.0.0.0", () => {
  console.log(`VIGORX funcionando na porta ${PORT}`);
});
