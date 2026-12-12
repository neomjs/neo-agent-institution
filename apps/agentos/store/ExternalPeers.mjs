import ExternalPeerModel from '../model/ExternalPeer.mjs';
import Store             from '../../../node_modules/neo.mjs/src/data/Store.mjs';

/**
 * @summary The tenant's declared external peers, one {@link AgentOS.model.ExternalPeer} per alias. Hosted
 * by the cockpit's `state.Provider` beside {@link AgentOS.store.FleetRoster} and never merged into it, so the
 * health bar, the Start plan and lifecycle selection, which read the roster, cannot see a peer.
 *
 * It starts empty and stays empty without a declaration: {@link AgentOS.util.ExternalPeerRead} lands the
 * shell's answer, and an empty Store is what keeps the Fleet view's peer section away.
 * @class AgentOS.store.ExternalPeers
 * @extends Neo.data.Store
 */
class ExternalPeers extends Store {
    static config = {
        /**
         * @member {String} className='AgentOS.store.ExternalPeers'
         * @protected
         */
        className: 'AgentOS.store.ExternalPeers',
        /**
         * Mirrored from the model: the collection layer's `'id'` default would win otherwise.
         * @member {String} keyProperty='alias'
         */
        keyProperty: 'alias',
        /**
         * @member {Neo.data.Model} model=ExternalPeerModel
         * @reactive
         */
        model: ExternalPeerModel
    }
}

export default Neo.setupClass(ExternalPeers);
