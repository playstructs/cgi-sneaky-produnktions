// Recovering the account of a player who belongs to another guild.
//
// webapp recovers an account through the guild it plays through. Guild APIs
// can be shared by several guilds (Sneaky Produnktions' is SN Corp's), so the API
// accepting a login says nothing about which guild the player is in: a player
// of another guild could sign in here and play as that guild's member. So the
// chain is asked first, before webapp's recovery makes any guild API call,
// and recovery goes on only once the chain shows the player in this guild.
//
// A player of another guild is moved here by their own recovery key.
// MsgGuildMembershipJoin, signed by the player's own address, joins a guild
// whose join minimum is 0 without anyone else's consent (the chain asks only
// for the player's own GuildMembership permission, which a recovery key holds),
// leaves the old guild and connects the player to the new guild's entry
// substation. It is signed directly, not through webapp's signing queue, which
// needs a guild API session the player can't have yet. Recovery then waits
// for the chain to show the move and for the guild API to know the player and
// accept their login (its indexer trails the chain by a few blocks).
//
// When recovery can't go on it throws. webapp takes only a false from its
// recovery to mean a wrong key ("did not match any known account"); none of
// these stops is that, so webapp says recovery is unavailable instead.
import {chain} from './guild.js';
import {FEE} from '../../structs-webapp/src/js/constants/Fee.js';

const JOIN = '/structs.structs.MsgGuildMembershipJoin';
const POLL_MS = 3000;
const CHAIN_WAIT_MS = 60000;
const API_WAIT_MS = 180000;

function pause(ms, signal) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, ms);
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal?.addEventListener('abort', abort, {once: true});
  });
}

/**
 * Asks until `check` answers true or `ms` has passed.
 *
 * @param {function(): Promise<boolean>} check
 * @return {Promise<boolean>} whether it answered true in time
 */
async function until(check, ms, signal) {
  const deadline = Date.now() + ms;
  for (;;) {
    signal?.throwIfAborted();
    try {
      if (await check()) return true;
    } catch (error) {
      console.debug(`[sneaky] recovery: still waiting (${error.message})`);
    }
    if (Date.now() >= deadline) return false;
    await pause(POLL_MS, signal);
  }
}

/**
 * The address's player as the chain has it. An unknown address is answered
 * with an empty playerId; an error means the chain could not be read.
 *
 * @return {Promise<{playerId: string, guildId: string}|null>} null: not a player
 */
async function playerOf(address) {
  const {playerId} = await chain(`/structs/address/${encodeURIComponent(address)}`);
  if (!playerId) return null;
  const {Player} = await chain(`/structs/player/${encodeURIComponent(playerId)}`);
  if (!Player) throw new Error(`player ${playerId} unreadable`);
  return {playerId, guildId: Player.guildId || ''};
}

/**
 * Signs and broadcasts the join with the recovery key.
 *
 * Not through webapp's signing queue: the queue takes each transaction's chain
 * context from the guild API's /block, which answers only a logged-in session,
 * and the player can log in only once they have joined. The signing client
 * reads the account and the chain from the node itself.
 */
async function sendJoin(authManager, address, guildId, signal) {
  const signing = authManager.signingClientManager;
  await signing.initSigningClient();
  signal.throwIfAborted();

  // An earlier attempt may have left its join in the queue, where it waits for
  // a session it cannot get. It would only be refused once the player is in.
  // The queue refuses while it is busy retrying it, so this is tried a few times.
  for (const tx of signing.queue.immediateQueue.filter(tx => tx.message?.typeUrl === JOIN)) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const cancelled = await signing.queue.cancelQueueItem(tx.id).catch(error => {
        console.debug(`[sneaky] recovery: ${error.message}`);
        return false;
      });
      if (cancelled) break;
      await pause(1000, signal);
    }
  }

  // guildId alone: the player is the signer's own, the substation the guild's entry substation.
  const message = {
    typeUrl: JOIN,
    value: signing.registry.lookupType(JOIN).fromPartial({creator: address, guildId}),
  };
  try {
    const hash = await authManager.gameState.signingClient.signAndBroadcastSync(address, [message], FEE, '');
    console.info(`[sneaky] recovery: join sent, ${hash}`);
  } catch (error) {
    // Refused at check (already a member, for one) or the node unreachable:
    // the chain, read next, decides either way.
    console.warn(`[sneaky] recovery: join not sent: ${error.message}`);
  }
  signal.throwIfAborted();
}

/**
 * Makes sure a recovered player is in this guild before any guild API call,
 * moving them here from another guild when they can be.
 *
 * @param {AuthManager} authManager webapp's, with the recovery key loaded
 * @param {string} address the recovery key's address
 * @param {AbortSignal} signal
 * @param {function(string): void} say shows progress on the waiting page
 * @return {Promise<void>} once recovery may go on: the chain shows the player in
 *   this guild (and, after a move, the guild API knows them), or the key is no
 *   player's (webapp then reports a wrong key)
 * @throws when recovery can't go on, which is never a wrong key
 */
async function ensureInThisGuild(authManager, address, signal, say = () => {}) {
  const here = authManager.gameState.thisGuild;
  const stopped = reason => {
    console.warn(`[sneaky] recovery stopped: ${reason}`);
    return new Error(`Recovery stopped: ${reason}`);
  };
  if (!here?.id) throw stopped('no guild chosen');

  let player;
  try {
    player = await playerOf(address);
  } catch (error) {
    throw stopped(`the chain could not be read (${error.message})`);
  }
  signal.throwIfAborted();
  if (!player) return;
  if (player.guildId === here.id) return;

  let theirs;
  let ours;
  try {
    [{Guild: theirs}, {Guild: ours}] = await Promise.all([
      player.guildId ? chain(`/structs/guild/${encodeURIComponent(player.guildId)}`) : {Guild: null},
      chain(`/structs/guild/${encodeURIComponent(here.id)}`),
    ]);
  } catch (error) {
    throw stopped(`the guilds could not be read (${error.message})`);
  }
  signal.throwIfAborted();
  if (theirs?.owner === player.playerId) {
    // Leaving would leave the guild they own behind.
    throw stopped(`${player.playerId} owns guild ${player.guildId}`);
  }
  if (String(ours?.joinInfusionMinimum ?? '') !== '0') {
    // Joining past a minimum means moving the player's stake to this guild's
    // reactor, which recovery does not do on their behalf.
    throw stopped(`guild ${here.id} asks a join minimum of ${ours?.joinInfusionMinimum}`);
  }

  const name = here.name || ours?.name || here.id;
  console.info(`[sneaky] recovery: moving ${player.playerId} from guild ${player.guildId || '(none)'} to ${here.id}`);
  say(`Your account belongs to another guild. Moving it to ${name}…`);

  await sendJoin(authManager, address, here.id, signal);

  // The chain, not the transaction's outcome, decides: a join that landed
  // after its outcome was lost still counts.
  const moved = await until(async () => (await playerOf(address))?.guildId === here.id, CHAIN_WAIT_MS, signal);
  if (!moved) throw stopped(`${player.playerId} is still not in guild ${here.id}`);

  say(`Waiting for ${name} to recognize your account…`);
  const known = await until(async () => {
    await authManager.guildAPI.getPlayerIdByAddressAndGuild(address, here.id);
    return authManager.reauthenticate();
  }, API_WAIT_MS, signal);
  if (!known) {
    // The move is on chain: trying again later finds the player in this guild.
    // Going on now, webapp would find no player and report a wrong key.
    throw stopped(`guild ${here.id}'s API does not accept ${player.playerId} yet`);
  }
  say('Recovering your account.');
}

export const recovery = Object.freeze({ensureInThisGuild});
