const { joinVoiceChannel, VoiceConnectionStatus, entersState } = require("@discordjs/voice");
const logger = require("../core/logger");

async function connectToVoice(client, acc, signal) {
  signal.throwIfAborted();
  const channel = await client.channels.fetch(acc.voiceChannelId);
  signal.throwIfAborted();

  if (!channel) {
    throw new Error(`Voice channel not found: ${acc.voiceChannelId}`);
  }

  const connection = joinVoiceChannel({
    channelId: channel.id,
    guildId: acc.guildId,
    group: client.user.id,
    adapterCreator: channel.guild.voiceAdapterCreator,
    selfDeaf: acc.selfDeaf,
    selfMute: acc.selfMute,
  });

  try {
    await entersState(
      connection,
      VoiceConnectionStatus.Ready,
      AbortSignal.any([signal, AbortSignal.timeout(20000)])
    );
    signal.throwIfAborted();
    logger(`[${client.user.tag}] Joined Voice: ${channel.name}`);
    return connection;
  } catch (err) {
    try {
      connection.destroy();
    } catch (_) {}

    if (!signal.aborted) {
      logger(`[VOICE ERR] ${client.user?.tag}: ${err.message}`);
    }
    throw err;
  }
}

module.exports = { connectToVoice };
