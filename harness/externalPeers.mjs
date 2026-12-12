import fs                  from 'node:fs';
import path                from 'node:path';
import {isExternalLinkUrl} from './contentPolicy.mjs';

/**
 * @module harness/externalPeers
 * @summary The tenant's declaration of the agents its seats exchange requests with on other platforms.
 * `external-peers.json` under Electron's `userData`, beside `plane.json`, lists each peer's alias, channel
 * and optional link to the tenant's own route page. The tenant writes it; only main reads it, and the App
 * worker receives the list through the preload (`neoShell.externalPeers`). A peer is no seat: nothing here
 * touches the Fleet registry, and the declaration grants no memory or repository access.
 *
 * The file is `{"peers": [{"alias": "ivy", "channel": "…", "link": "https://…"}]}`. A missing file declares
 * no peer. A file that does not parse, and an entry that breaks a rule, are left out with a reason main
 * logs: a hand-written file fails in the log, never as a card that says something false.
 */

/**
 * @type {String}
 */
export const EXTERNAL_PEERS_FILE = 'external-peers.json';

/**
 * The alias becomes the exchange tag `external-peer:<alias>`, and the plane folds every tag's case and
 * punctuation into one lower-kebab key (`ivy`, `Ivy` and `IVY` read one record). An alias is that key already,
 * so two declared aliases never read each other's records.
 * @type {RegExp}
 */
const ALIAS = /^(?=.{1,64}$)[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * The alias whose tag folds into the tag every exchange record carries, so it would read them all.
 * @type {String}
 */
const EXCHANGE_ALIAS = 'exchange';

/**
 * @type {Number}
 */
const MAX_CHANNEL_LENGTH = 80;

/**
 * @summary One declared entry as the App worker receives it, or the reason it is left out. The channel is
 * free text; a link must be an https URL without credentials. `linkOpens` says whether the shell's window
 * policy hands that link to the system browser ({@link isExternalLinkUrl}), so the card never renders an
 * anchor the shell would swallow.
 * @param {*} entry One item of the file's `peers` array.
 * @returns {{peer: Object}|{reason: String}} `peer` is `{alias, channel, link, linkOpens}`.
 */
export function normalizeExternalPeer(entry) {
    const
        alias   = typeof entry?.alias   === 'string' ? entry.alias.trim()   : '',
        channel = typeof entry?.channel === 'string' ? entry.channel.trim() : '',
        rawLink = entry?.link ?? null;

    if (!ALIAS.test(alias)) {
        return {reason: 'alias must be 1-64 lowercase letters or digits, in words joined by single dashes'}
    }

    if (alias === EXCHANGE_ALIAS) {
        return {reason: `alias "${EXCHANGE_ALIAS}" would read every exchange record`}
    }

    if (!channel || channel.length > MAX_CHANNEL_LENGTH) {
        return {reason: `channel must be text of 1-${MAX_CHANNEL_LENGTH} characters`}
    }

    if (rawLink === null) {
        return {peer: {alias, channel, link: null, linkOpens: false}}
    }

    let url;

    try {
        url = new URL(String(rawLink))
    } catch {
        return {reason: 'link must be an absolute https URL'}
    }

    if (url.protocol !== 'https:' || url.username || url.password) {
        return {reason: 'link must be an https URL without credentials'}
    }

    return {peer: {alias, channel, link: url.href, linkOpens: isExternalLinkUrl(url.href)}}
}

/**
 * @summary Reads the declared peers. A missing file declares none and refuses nothing; an unreadable or
 * malformed file declares none and names why; an invalid or repeated alias is left out with its reason.
 * @param {Object} options
 * @param {String} options.dir Directory holding the file (Electron `userData`).
 * @param {Object} [options.fsModule=fs]
 * @returns {{peers: Object[], refusals: String[]}}
 */
export function readExternalPeers({dir, fsModule = fs}) {
    let record, text;

    try {
        text = fsModule.readFileSync(path.join(dir, EXTERNAL_PEERS_FILE), 'utf8')
    } catch (error) {
        return {peers: [], refusals: error?.code === 'ENOENT' ? [] : [`${EXTERNAL_PEERS_FILE}: ${error?.code ?? error?.message}`]}
    }

    try {
        record = JSON.parse(text)
    } catch {
        return {peers: [], refusals: [`${EXTERNAL_PEERS_FILE} is not valid JSON`]}
    }

    if (!Array.isArray(record?.peers)) {
        return {peers: [], refusals: [`${EXTERNAL_PEERS_FILE} has no "peers" array`]}
    }

    const peers = [], refusals = [], aliases = new Set();

    record.peers.forEach((entry, index) => {
        const {peer, reason} = normalizeExternalPeer(entry);

        if (reason) {
            refusals.push(`${EXTERNAL_PEERS_FILE} peers[${index}]: ${reason}`)
        } else if (aliases.has(peer.alias)) {
            refusals.push(`${EXTERNAL_PEERS_FILE} peers[${index}]: alias "${peer.alias}" is declared twice`)
        } else {
            aliases.add(peer.alias);
            peers.push(peer)
        }
    });

    return {peers, refusals}
}
