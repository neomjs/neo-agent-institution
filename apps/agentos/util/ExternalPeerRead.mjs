import Base          from '../../../node_modules/neo.mjs/src/core/Base.mjs';
import TargetBinding from './TargetBinding.mjs';

/**
 * @summary The Fleet cockpit's external-peer read: the tenant's declared peers from the shell
 * (`Neo.main.addon.ShellPlane#externalPeers`) and, per peer, its newest exchange record through the bridge's
 * observer mailbox read (`fleetMailboxMirror({observer})`, the mode that honours `taggedConcepts`).
 *
 * A seat records an exchange as a wake-suppressed broadcast to `AGENT:*` tagged
 * `['external-peer-exchange', 'external-peer:<alias>']`. The plane stamps the sender, so "by <seat>" is never a
 * field a writer fills in. What the cockpit observes is that record, not the exchange, and nothing here observes
 * whether the peer is there. The observer requires every tag it is given but admits direct messages too, and
 * cannot be narrowed to broadcasts, so the record is the newest row of the answer sent to `AGENT:*`.
 *
 * It keeps the cockpit's read laws: every wire read is bounded and counted in flight for the liveness cadence,
 * a generation fence lets the newest pass land, a read through another profile's bridge first retires the held
 * records ({@link AgentOS.util.TargetBinding#retireExternalPeers}), and a record that could not be read says
 * `unavailable`, never `none`. One pass lands in the provider's `externalPeers` Store in one write; a pass whose
 * declaration read failed lands nothing, so the held peers stay.
 * @class AgentOS.util.ExternalPeerRead
 * @extends Neo.core.Base
 */
class ExternalPeerRead extends Base {
    /**
     * The tag every exchange record carries beside its alias tag.
     * @member {String} EXCHANGE_TAG='external-peer-exchange'
     * @static
     */
    static EXCHANGE_TAG = 'external-peer-exchange'
    /**
     * How many of the newest rows carrying both tags one read searches for the broadcast. A full page of direct
     * messages proves nothing about the rows beyond it, so it reads `unavailable`.
     * @member {Number} EXCHANGE_SEARCH_LIMIT=20
     * @static
     */
    static EXCHANGE_SEARCH_LIMIT = 20

    static config = {
        /**
         * @member {String} className='AgentOS.util.ExternalPeerRead'
         * @protected
         */
        className: 'AgentOS.util.ExternalPeerRead'
    }

    /**
     * @summary The tag one peer's exchange records carry.
     * @param {String} alias The declared alias
     * @returns {String}
     */
    static aliasTag(alias) {
        return `external-peer:${alias}`
    }

    /**
     * @summary One peer's exchange fields from its observer read: the newest broadcast's instant and sender;
     * `none` when the answer holds every match and no broadcast; `unavailable` for anything else (a refusal, an
     * unwired verb, a failed read, a page that may hide a broadcast beyond it).
     * @param {Object|null} answer The observer read's answer, `null` when the read failed or had no verb.
     * @returns {{exchangeAt: String|null, exchangeBy: String|null, exchangeState: String}}
     */
    static exchange(answer) {
        let messages = Array.isArray(answer?.messages) ? answer.messages : null,
            record   = messages?.find(message => message.to === 'AGENT:*');

        if (record) {
            return {exchangeAt: record.sentAt ?? null, exchangeBy: record.from ?? null, exchangeState: 'recorded'}
        }

        // Without a broadcast in the page, only a page holding every match proves there is none
        return {
            exchangeAt   : null,
            exchangeBy   : null,
            exchangeState: messages && (messages.length === 0 || answer.truncated === false) ? 'none' : 'unavailable'
        }
    }

    /**
     * @summary Read the declaration and every peer's newest record, then land the rows if no newer pass started
     * meanwhile and the owner and its Store live.
     * @param {AgentOS.view.fleet.cockpit.Controller} owner The cockpit controller.
     * @returns {Promise<Object[]|null>} The rows landed, or `null` when nothing landed.
     */
    static async load(owner) {
        let {bridge}   = owner,
            profileId  = bridge?.profileId ?? null,
            generation = ++owner.externalPeersReadGeneration,
            store      = owner.resolveProviderStore?.('externalPeers') ?? null,
            declared, rows;

        if (!store) {
            return null
        }

        TargetBinding.retireExternalPeers(owner, {profileId, store});

        declared = await ExternalPeerRead.wire(owner, () => Neo.main?.addon?.ShellPlane?.externalPeers({windowId: owner.windowId}));

        if (declared === null || owner.isDestroyed || store.isDestroyed) {
            return null
        }

        rows = await Promise.all((declared?.peers ?? []).map(peer => ExternalPeerRead.readPeer({bridge, owner, peer})));

        if (generation !== owner.externalPeersReadGeneration || owner.isDestroyed || store.isDestroyed) {
            return null
        }

        owner.externalPeersProfileId = profileId;
        store.data = rows;

        return rows
    }

    /**
     * @summary One declared peer as a row: the declaration plus the exchange fields of its newest record among
     * the rows carrying both tags. A bridge without the mirror verb reads nothing, so the record stays `unavailable`.
     * @param {Object}                                data
     * @param {Object|undefined}                      data.bridge The bridge this pass reads through
     * @param {AgentOS.view.fleet.cockpit.Controller} data.owner  The cockpit controller
     * @param {Object}                                data.peer   One declared peer `{alias, channel, link, linkOpens}`
     * @returns {Promise<Object>} The row for {@link AgentOS.store.ExternalPeers}.
     */
    static async readPeer({bridge, owner, peer}) {
        let answer = typeof bridge?.fleetMailboxMirror === 'function'
            ? await ExternalPeerRead.wire(owner, () => bridge.fleetMailboxMirror({
                limit         : ExternalPeerRead.EXCHANGE_SEARCH_LIMIT,
                observer      : {scope: 'all'},
                projection    : 'compact',
                taggedConcepts: [ExternalPeerRead.EXCHANGE_TAG, ExternalPeerRead.aliasTag(peer.alias)]
            }))
            : null;

        return {...peer, ...ExternalPeerRead.exchange(answer)}
    }

    /**
     * @summary One bounded wire read, counted in flight until the wire itself settles: an answer resolves as given,
     * a failure or timeout as `null`. A missing addon answers `undefined`: no shell, so no declaration.
     * @param {AgentOS.view.fleet.cockpit.Controller} owner The cockpit controller.
     * @param {Function} call Starts the read.
     * @returns {Promise<Object|null|undefined>}
     */
    static wire(owner, call) {
        owner.externalPeersReadInFlight++;

        return owner.boundedRead(
            Promise.resolve().then(call),
            () => { owner.externalPeersReadInFlight-- }
        ).catch(() => null)
    }
}

export default Neo.setupClass(ExternalPeerRead);
