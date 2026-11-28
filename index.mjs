import http from "http";
import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
} from "@whiskeysockets/baileys";
import pino from "pino";
import QRCode from "qrcode";
import * as googleTTS from "google-tts-api";
import { execFile } from "child_process";
import { promisify } from "util";
import fs from "fs/promises";
import os from "os";
import path from "path";

const execFileAsync = promisify(execFile);

const PORT = process.env.PORT || 3000;
const CHAT_PERMITIDO = "120363414895255011@g.us";
let ultimoQR = null;
let conectado = false;

function azar(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function elegirDeLista(lista) {
  return lista[Math.floor(Math.random() * lista.length)];
}

async function enviarAudioTTS(sock, chatId, msg, frase, filtroAudio = null) {
  const tmpDir = os.tmpdir();
  const idUnico = `${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const mp3Path = path.join(tmpDir, `${idUnico}.mp3`);
  const oggPath = path.join(tmpDir, `${idUnico}.ogg`);

  try {
    const base64Audio = await googleTTS.getAudioBase64(frase.slice(0, 200), {
      lang: "es",
      slow: false,
      host: "https://translate.google.com",
      timeout: 10000,
    });

    const mp3Buffer = Buffer.from(base64Audio, "base64");
    if (!mp3Buffer.length) {
      throw new Error("El audio generado vino vacío");
    }

    await fs.writeFile(mp3Path, mp3Buffer);

    const argsFFmpeg = ["-y", "-i", mp3Path];
    if (filtroAudio) {
      argsFFmpeg.push("-af", filtroAudio);
    }
    argsFFmpeg.push(
      "-c:a",
      "libopus",
      "-b:a",
      "32k",
      "-vbr",
      "on",
      "-application",
      "voip",
      oggPath
    );

    await execFileAsync("ffmpeg", argsFFmpeg);

    const oggBuffer = await fs.readFile(oggPath);

    await sock.sendMessage(
      chatId,
      {
        audio: oggBuffer,
        mimetype: "audio/ogg; codecs=opus",
        ptt: true,
      },
      { quoted: msg }
    );
  } catch (err) {
    console.error("Error generando/convirtiendo audio TTS:", err);
    await sock.sendMessage(
      chatId,
      { text: `No pude enviar el audio: ${err?.message || "error desconocido"}` },
      { quoted: msg }
    );
  } finally {
    await fs.unlink(mp3Path).catch(() => {});
    await fs.unlink(oggPath).catch(() => {});
  }
}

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
        if (!msg.message) continue;
        const chatId = msg.key.remoteJid;
        if (!chatId || chatId === "status@broadcast") continue;
        if (chatId !== CHAT_PERMITIDO) continue;

        const texto = (
          msg.message.conversation ||
          msg.message.extendedTextMessage?.text ||
          ""
        ).trim();
        const cmd = texto.toLowerCase();

        if (cmd === "!ping") {
          await sock.sendMessage(chatId, { text: "pong" }, { quoted: msg });
        } else if (cmd === "!ayuda" || cmd === "!comandos") {
          const menu = [
            "🤖 *Comandos disponibles:*",
            "• *!ping* — responde pong",
            "• *!dado* — número del 1 al 6",
            "• *!moneda* — cara o seca",
            "• *!elegir op1 | op2* — elige al azar",
            "• *!ruleta* — ruleta del 1 al 6",
            "• *!pregunta <texto>* — bola mágica",
            "• *!ship <texto>* — porcentaje de compatibilidad",
            "• *!decir / !voz <texto>* — nota de voz",
            "• *!ardilla / !grave / !rapido / !robot <texto>* — voces con efecto",
          ].join("\n");
          await sock.sendMessage(chatId, { text: menu }, { quoted: msg });
        } else if (cmd === "!dado") {
          const num = azar(1, 6);
          await sock.sendMessage(chatId, { text: `🎲 Salió el *${num}*` }, { quoted: msg });
        } else if (cmd === "!moneda") {
          const lado = elegirDeLista(["Cara", "Seca"]);
          await sock.sendMessage(chatId, { text: `🪙 Salió *${lado}*` }, { quoted: msg });
        } else if (cmd.startsWith("!elegir ")) {
          const raw = texto.slice(8).trim();
          const opciones = raw
            .split("|")
            .map((o) => o.trim())
            .filter(Boolean);

          if (opciones.length < 2) {
            await sock.sendMessage(
              chatId,
              { text: "Usalo así: *!elegir opcion 1 | opcion 2*" },
              { quoted: msg }
            );
          } else {
            const elegida = elegirDeLista(opciones);
            await sock.sendMessage(
              chatId,
              { text: `🤔 Elijo: *${elegida}*` },
              { quoted: msg }
            );
          }
        } else if (cmd === "!ruleta") {
          const tiro = azar(1, 6);
          const msgRuleta =
            tiro === 1
              ? "💥 *¡BANG!* Te tocó el 1."
              : `😅 Clic... safaste (salió el *${tiro}*).`;
          await sock.sendMessage(chatId, { text: msgRuleta }, { quoted: msg });
        } else if (cmd.startsWith("!pregunta ")) {
          const duda = texto.slice(10).trim();
          if (!duda) {
            await sock.sendMessage(
              chatId,
              { text: "Escribí una pregunta. Ej: *!pregunta ¿hoy sale algo?*" },
              { quoted: msg }
            );
            continue;
          }
          const respuesta = elegirDeLista([
            "Sí, de una.",
            "Ni ahí.",
            "Capaz que sí, capaz que no.",
            "Preguntame más tarde.",
            "Sin dudas.",
            "Hoy no es el día.",
          ]);
          await sock.sendMessage(chatId, { text: `🎱 *${respuesta}*` }, { quoted: msg });
        } else if (cmd.startsWith("!ship ")) {
          const pareja = texto.slice(6).trim();
          if (!pareja) {
            await sock.sendMessage(
              chatId,
              { text: "Usalo así: *!ship Juan y Ana*" },
              { quoted: msg }
            );
            continue;
          }
          const porcentaje = azar(0, 100);
          await sock.sendMessage(
            chatId,
            { text: `💘 *${pareja}* tiene un *${porcentaje}%* de compatibilidad.` },
            { quoted: msg }
          );
        } else if (cmd.startsWith("!decir ") || cmd.startsWith("!voz ")) {
          const frase = texto.slice(7).trim();
          if (!frase) {
            await sock.sendMessage(
              chatId,
              { text: "Escribí algo después del comando. Ej: *!decir hola gente*" },
              { quoted: msg }
            );
            continue;
          }
          await enviarAudioTTS(sock, chatId, msg, frase, null);
        } else if (cmd.startsWith("!ardilla ")) {
          const frase = texto.slice(9).trim();
          if (!frase) {
            await sock.sendMessage(
              chatId,
              { text: "Escribí algo después de *!ardilla*. Ej: *!ardilla hola gente*" },
              { quoted: msg }
            );
            continue;
          }
          await enviarAudioTTS(
            sock,
            chatId,
            msg,
            frase,
            "asetrate=24000*1.35,aresample=48000,atempo=0.95"
          );
        } else if (cmd.startsWith("!grave ")) {
          const frase = texto.slice(7).trim();
          if (!frase) {
            await sock.sendMessage(
              chatId,
              { text: "Escribí algo después de *!grave*. Ej: *!grave hola gente*" },
              { quoted: msg }
            );
            continue;
          }
          await enviarAudioTTS(
            sock,
            chatId,
            msg,
            frase,
            "asetrate=24000*0.72,aresample=48000,atempo=1.05"
          );
        } else if (cmd.startsWith("!rapido ")) {
          const frase = texto.slice(8).trim();
          if (!frase) {
            await sock.sendMessage(
              chatId,
              { text: "Escribí algo después de *!rapido*. Ej: *!rapido hola gente*" },
              { quoted: msg }
            );
            continue;
          }
          await enviarAudioTTS(sock, chatId, msg, frase, "atempo=1.5");
        } else if (cmd.startsWith("!robot ")) {
          const frase = texto.slice(7).trim();
          if (!frase) {
            await sock.sendMessage(
              chatId,
              { text: "Escribí algo después de *!robot*. Ej: *!robot modo robot activado*" },
              { quoted: msg }
            );
            continue;
          }
          await enviarAudioTTS(
            sock,
            chatId,
            msg,
            frase,
            "afftfilt=real='hypot(re,im)':imag='0',asetrate=24000*0.92,aresample=48000"
          );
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
