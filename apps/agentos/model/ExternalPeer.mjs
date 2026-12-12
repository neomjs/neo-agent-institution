import Model from '../../../node_modules/neo.mjs/src/data/Model.mjs';

/**
 * @summary One agent the tenant's seats exchange requests with on another platform: a principal the Fleet
 * does not run, keyed by the alias the tenant declared in `external-peers.json` (`harness/externalPeers.mjs`).
 *
 * The declaration supplies `alias`, `channel`, `link` and `linkOpens`; the newest broadcast tagged both
 * `external-peer-exchange` and `external-peer:<alias>` supplies the exchange fields
 * ({@link AgentOS.util.ExternalPeerRead}). Sibling of {@link AgentOS.model.FleetAgent} by design, never a row of it:
 * a peer has no state, presence, lifecycle or registry entry, so nothing that reads seats can count one.
 * @class AgentOS.model.ExternalPeer
 * @extends Neo.data.Model
 */
class ExternalPeer extends Model {
    static config = {
        /**
         * @member {String} className='AgentOS.model.ExternalPeer'
         * @protected
         */
        className: 'AgentOS.model.ExternalPeer',
        /**
         * @member {Object[]} fields
         */
        fields: [{
            name: 'alias',
            type: 'String'
        }, {
            name: 'channel',
            type: 'String'
        }, {
            // the ISO instant of the newest recorded exchange, null when none is recorded or readable
            name        : 'exchangeAt',
            defaultValue: null
        }, {
            // the seat that recorded it: the broadcast's sender, which the plane stamps
            name        : 'exchangeBy',
            defaultValue: null
        }, {
            // 'recorded' | 'none' | 'unavailable': a record that could not be read never reads as 'none'
            name        : 'exchangeState',
            type        : 'String',
            defaultValue: 'unavailable'
        }, {
            name        : 'link',
            defaultValue: null
        }, {
            // whether the shell hands `link` to the system browser; the card renders an anchor only then
            name        : 'linkOpens',
            type        : 'Boolean',
            defaultValue: false
        }],
        /**
         * @member {String} keyProperty='alias'
         * @reactive
         */
        keyProperty: 'alias'
    }
}

export default Neo.setupClass(ExternalPeer);
