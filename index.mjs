import http from "http";
import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
} from "@whiskeysockets/baileys";
import pino from "pino";
import qrcode from "qrcode-terminal";

const PORT = process.env.PORT || 3000;
http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/plain" });
  res.end("Bot activo\n");
}).listen(PORT, () => {
  console.log(`Servidor web escuchando en puerto ${PORT}`);
});

let reconectando = false;

async function iniciarBot() {
  if (reconectando) return;
  reconectando = true;

  try {
    const { state, saveCreds } = await useMultiFileAuthState("./auth_info");
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
      version,
      auth: state,
      logger: pino({ level: "silent" }),
      browser: ["Bot Node", "Chrome", "1.0.0"],
    });

    sock.ev.on("creds.update", saveCreds);

    sock.ev.on("connection.update", (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        console.log("\nEscaneá este código QR con WhatsApp:\n");
        qrcode.generate(qr, { small: true });
      }

      if (connection === "open") {
        reconectando = false;
        console.log("Bot conectado y listo.");
      }

      if (connection === "close") {
        reconectando = false;
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const cerroSesion = statusCode === DisconnectReason.loggedOut;

        console.log(`Conexión cerrada (código: ${statusCode || "desconocido"}).`);

        if (!cerroSesion) {
          setTimeout(() => iniciarBot(), 3000);
        }
      }
    });

    sock.ev.on("messages.upsert", async ({ messages, type }) => {
      if (type !== "notify") return;
      for (const msg of messages) {
        if (!msg.message || msg.key.fromMe) continue;
        const chatId = msg.key.remoteJid;
        if (!chatId || chatId === "status@broadcast") continue;

        const texto = (
          msg.message.conversation ||
          msg.message.extendedTextMessage?.text ||
          ""
        ).trim();

        if (texto.toLowerCase() === "!ping") {
          await sock.sendMessage(chatId, { text: "pong" }, { quoted: msg });
        }
      }
    });
  } catch (err) {
    reconectando = false;
    console.error("Error al iniciar:", err);
    setTimeout(() => iniciarBot(), 5000);
  }
}

iniciarBot();
