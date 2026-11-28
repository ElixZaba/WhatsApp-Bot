import http from "http";
import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
} from "@whiskeysockets/baileys";
import pino from "pino";
import QRCode from "qrcode";

const PORT = process.env.PORT || 3000;
let ultimoQR = null;
let conectado = false;

http.createServer(async (req, res) => {
  if (req.url === "/qr") {
    if (conectado) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<h2>Bot ya conectado a WhatsApp.</h2>");
      return;
    }
    if (!ultimoQR) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<h2>Todavia no hay QR generado. Esperá unos segundos y recargá (F5).</h2>");
      return;
    }
    try {
      const dataUrl = await QRCode.toDataURL(ultimoQR, { width: 320, margin: 2 });
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`
        <html>
          <body style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;font-family:sans-serif;background:#111;color:#fff;">
            <h2>Escaneá este QR con WhatsApp</h2>
            <img src="${dataUrl}" alt="QR WhatsApp" />
            <p>Si vence, recargá la página con F5.</p>
          </body>
        </html>
      `);
    } catch (e) {
      res.writeHead(500, { "Content-Type": "text/plain" });
      res.end("Error generando imagen QR");
    }
    return;
  }

  res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("Bot activo. Usá /qr para ver el codigo QR.\n");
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
        ultimoQR = qr;
        conectado = false;
        console.log("Nuevo QR disponible en /qr");
      }

      if (connection === "open") {
        reconectando = false;
        conectado = true;
        ultimoQR = null;
        console.log("Bot conectado y listo.");
      }

      if (connection === "close") {
        reconectando = false;
        conectado = false;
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

        if (chatId.endsWith("@g.us")) {
          try {
            const meta = await sock.groupMetadata(chatId);
            console.log("Grupo:", meta.subject, "| ID:", chatId);
          } catch {
            console.log("Grupo sin metadata | ID:", chatId);
          }
        } else {
          console.log("Chat privado | ID:", chatId);
        }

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
