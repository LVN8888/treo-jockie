const fs = require("fs");
const { setTimeout: wait } = require("node:timers/promises");
const { connectToVoice } = require("../services/voicePipeline");
const { sendVoiceChat } = require("../services/discordSender");
const logger = require("./logger");
const resolveEnvPath = require("../config/resolveEnvPath");

function saveToEnv(accIndex, baseKey, newValue) {
  try {
    const envPath = resolveEnvPath();
    if (!fs.existsSync(envPath)) return false;

    let envContent = fs.readFileSync(envPath, "utf8");
    const suffix = accIndex !== "default" ? `_${accIndex}` : "";
    const fullKey = `${baseKey}${suffix}`;
    const regex = new RegExp(`^${fullKey}=.*$`, "m");

    if (regex.test(envContent)) {
      envContent = envContent.replace(regex, `${fullKey}=${newValue}`);
    } else {
      envContent += `\n${fullKey}=${newValue}`;
    }

    fs.writeFileSync(envPath, envContent, "utf8");
    return true;
  } catch (err) {
    logger(`[ENV ERROR] ${err.message}`);
    return false;
  }
}

async function startAccount(client, acc) {
  let connectionController = null;
  let musicController = null;
  let currentConnection = null;

  const stopMusicLoop = () => {
    musicController?.abort();
    musicController = null;
  };

  const startMusicLoop = async (joinFirst = false) => {
    stopMusicLoop();
    if (!acc.sendChat || !currentConnection) return;

    musicController = new AbortController();
    const { signal } = musicController;
    const channelId = acc.voiceChannelId;
    const options = { signal };

    try {
      if (joinFirst) {
        await wait(3000, undefined, options);
        await sendVoiceChat(client, channelId, "m!join", signal);
        await wait(3000, undefined, options);
      }

      while (!signal.aborted) {
        await sendVoiceChat(client, channelId, "m!leave", signal);
        await wait(5000, undefined, options);
        await sendVoiceChat(client, channelId, `m!p ${acc.playlist}`, signal);
        await wait(5000, undefined, options);
        await sendVoiceChat(client, channelId, "m!lq", signal);
        await wait(acc.intervalMs, undefined, options);
      }
    } catch (err) {
      if (!signal.aborted) {
        logger(`[MUSIC ERROR] ${client.user.tag}: ${err.message}`);
      }
    }
  };

  const stopVoice = () => {
    connectionController?.abort();
    connectionController = null;
    stopMusicLoop();

    const connection = currentConnection;
    currentConnection = null;
    try {
      connection?.destroy();
    } catch (err) {
      logger(`[DESTROY CONNECTION ERROR] ${client.user.tag}: ${err.message}`);
    }
  };

  const restartVoice = async (delay, joinMusic = false) => {
    stopVoice();
    const controller = new AbortController();
    const { signal } = controller;
    connectionController = controller;

    try {
      while (!signal.aborted) {
        if (delay > 0) await wait(delay, undefined, { signal });

        try {
          const connection = await connectToVoice(client, acc, signal);
          if (signal.aborted) {
            connection.destroy();
            return;
          }

          currentConnection = connection;
          startMusicLoop(joinMusic);
          return connection;
        } catch (err) {
          if (signal.aborted) return;
          logger(`[VOICE RETRY] ${client.user.tag}: ${err.message}. Retrying in 10s...`);
          delay = 10000;
        }
      }
    } catch (err) {
      if (!signal.aborted) throw err;
    } finally {
      if (connectionController === controller) {
        connectionController = null;
      }
    }
  };

  const handleReconnect = async () => {
    if (!acc.voiceEnabled || connectionController) return;
    logger(`[${client.user.tag}] Voice disconnected. Reconnecting in 10s...`);
    await restartVoice(10000);
  };

  setInterval(async () => {
    try {
      const guild = client.guilds.cache.get(acc.guildId);
      if (guild && !guild.voiceStates.cache.get(client.user.id)?.channelId) {
        await handleReconnect();
      }
    } catch (err) {
      logger(`[WATCHDOG ERROR - ${client.user.tag}] ${err.message}`);
    }
  }, 120000);

  client.on("voiceStateUpdate", async (oldState, newState) => {
    try {
      if (newState.guild.id !== acc.guildId || newState.id !== client.user.id) return;

      if (oldState.channelId && !newState.channelId) {
        await handleReconnect();
      } else if (oldState.channelId !== newState.channelId) {
        logger(
          `[${client.user.tag}] Moved: ${oldState.channel?.name || oldState.channelId || "none"} -> ${newState.channel?.name || newState.channelId}`
        );
      }
    } catch (err) {
      logger(`[VOICE STATE ERROR] ${client.user?.tag}: ${err.message}`);
    }
  });

  client.on("messageCreate", async (message) => {
    try {
      if (!message.author || message.author.id !== client.user.id) return;
      if (message.guildId !== acc.guildId) return;

      const args = message.content.trim().split(/ +/);
      const command = args.shift()?.toLowerCase();

      if (command === "!menu") {
        const statusMusic = acc.sendChat ? "🟢 **BẬT**" : "🔴 **TẮT**";
        let statusVoice = "🔴 **Đã dừng**";
        if (acc.voiceEnabled) {
          statusVoice = currentConnection ? "🟢 **Đang treo**" : "🔄 **Đang kết nối**";
        }

        const menuText =
          `**━━━ 🎛️ MENU BOT TREO JOCKIE 🎛️ ━━━**\n` +
          `👤 **Tài khoản:** \`${client.user.username}\`\n\n` +
          `📊 **TRẠNG THÁI HIỆN TẠI:**\n` +
          `> 📻 **Auto Music:** ${statusMusic}\n` +
          `> 🔊 **Voice:** ${statusVoice} · <#${acc.voiceChannelId}>\n` +
          `> 🎶 **Playlist:** \`${acc.playlist}\`\n\n` +
          `🛠️ **DANH SÁCH LỆNH:**\n` +
          "\`!music on\` / \`!music off\` ➔ Bật/tắt vòng lặp nhạc\n" +
          "\`!channel <ID_KÊNH>\` ➔ Đổi kênh treo\n" +
          "\`!playlist <Link>\` ➔ Đổi playlist mới\n" +
          "\`!stop\` ➔ Dừng treo và rời kênh voice\n" +
          "\`!reconnect\` ➔ Vào lại kênh voice và gửi lại lệnh Jockie nếu Auto Music đang bật";

        await message.reply(menuText).catch(() => {});
      }

      else if (command === "!music") {
        const action = args[0]?.toLowerCase();

        if (action === "on") {
          if (acc.sendChat) {
            return message.reply("⚠️ Music đang BẬT sẵn rồi!").catch(() => {});
          }

          acc.sendChat = true;
          saveToEnv(acc.index, "SEND_CHAT", "ON");
          startMusicLoop();
          await message.reply("🟢 Đã **BẬT** tự động gửi lệnh phát nhạc.").catch(() => {});
        }

        else if (action === "off") {
          if (!acc.sendChat) {
            return message.reply("⚠️ Music đang TẮT sẵn rồi!").catch(() => {});
          }

          acc.sendChat = false;
          saveToEnv(acc.index, "SEND_CHAT", "OFF");
          stopMusicLoop();
          await message.reply("🔴 Đã **TẮT** tự động gửi lệnh phát nhạc.").catch(() => {});
        }
      }

      else if (command === "!channel") {
        const newChannelId = args[0];

        if (!newChannelId || isNaN(newChannelId)) {
          return message
            .reply("⚠️ Lỗi: ID kênh không hợp lệ. VD: \`!channel 12345...\`")
            .catch(() => {});
        }

        acc.voiceChannelId = newChannelId;
        saveToEnv(acc.index, "VOICE_CHANNEL_ID", newChannelId);

        if (!acc.voiceEnabled) {
          return message.reply(`🔊 Đã lưu kênh <#${newChannelId}>. Gõ \`!reconnect\` để treo lại.`).catch(() => {});
        }

        const reply = message.reply(`🔄 Đang chuyển sang kênh: <#${newChannelId}>.`).catch(() => {});
        await restartVoice(2000, true);
        await reply;
      }

      else if (command === "!playlist") {
        const newPlaylist = args.join(" ");
        if (!newPlaylist) {
          return message
            .reply("⚠️ Lỗi: Bạn chưa nhập link playlist. VD: \`!playlist https://...\`")
            .catch(() => {});
        }

        acc.playlist = newPlaylist;
        saveToEnv(acc.index, "PLAYLIST", newPlaylist);
        startMusicLoop();
        await message.reply(`🎵 Đã đổi playlist thành: \`${newPlaylist}\`.`).catch(() => {});
      }

      else if (command === "!stop") {
        acc.voiceEnabled = false;
        stopVoice();
        const saved = saveToEnv(acc.index, "VOICE_ENABLED", "OFF");
        const warning = saved ? "" : "\n⚠️ Không lưu được trạng thái vào tệp cấu hình.";
        await message.reply(`🛑 Đã dừng treo và rời kênh voice. Gõ \`!reconnect\` để treo lại.${warning}`).catch(() => {});
      }

      else if (command === "!reconnect") {
        acc.voiceEnabled = true;
        const saved = saveToEnv(acc.index, "VOICE_ENABLED", "ON");
        const warning = saved ? "" : "\n⚠️ Không lưu được trạng thái vào tệp cấu hình.";
        const reply = message.reply(`🔄 Đang vào lại kênh voice…${warning}`).catch(() => {});
        const connection = await restartVoice(2000);
        const notification = await reply;

        if (notification) {
          const status = connection && connection === currentConnection
            ? "✅ Đã kết nối lại kênh voice."
            : "⏹️ Đã hủy kết nối lại.";
          await notification.edit(status + warning).catch(() => {});
        }
      }
    } catch (err) {
      logger(`[COMMAND ERROR] ${err.message}`);
    }
  });

  if (acc.voiceEnabled) await restartVoice(0);
}

module.exports = { startAccount };
