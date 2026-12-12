import CardComponent from './CardComponent.mjs';
import Component     from '../../../../../../node_modules/neo.mjs/src/component/Base.mjs';
import Container     from '../../../../../../node_modules/neo.mjs/src/container/Base.mjs';

/**
 * @summary The Fleet view's external-peer section: under the seat cards, one
 * {@link AgentOS.view.fleet.roster.peer.CardComponent} per peer the tenant declared, for principals the Fleet does
 * not run.
 *
 * It renders the provider's {@link AgentOS.store.ExternalPeers}, which the cockpit plumbs through the roster
 * ({@link AgentOS.view.fleet.roster.Container#peerStore}), and stays hidden while that Store is empty, so a
 * tenant without a declaration sees the Fleet view unchanged. It sits beside the seat list, never in it: the
 * health bar, the Start plan and lifecycle selection read the roster Store and cannot reach a peer.
 *
 * Cards key by alias: a peer that stays keeps its card across reads, one that leaves the declaration takes its
 * card with it.
 * @class AgentOS.view.fleet.roster.peer.Container
 * @extends Neo.container.Base
 */
class PeerSection extends Container {
    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.roster.peer.Container'
         * @protected
         */
        className: 'AgentOS.view.fleet.roster.peer.Container',
        /**
         * @member {String} ntype='fm-peer-section'
         * @protected
         */
        ntype: 'fm-peer-section',
        /**
         * @member {String[]} baseCls=['fm-peer-section']
         */
        baseCls: ['fm-peer-section'],
        /**
         * Hidden until the Store holds a peer.
         * @member {Boolean} hidden=true
         * @reactive
         */
        hidden: true,
        /**
         * The section head and the card row. Each card says itself that the Fleet does not run it, because a
         * cold reader meets one card, not the head.
         * @member {Object[]} items
         */
        items: [{
            module   : Component,
            cls      : ['fm-peer-section-head'],
            flex     : 'none',
            reference: 'peer-head',
            vdom     : {cn: [
                {tag: 'span', cls: ['fm-peer-section-title'], text: 'External peers'},
                {tag: 'span', cls: ['fm-peer-section-note'], text: 'agents on other platforms your seats exchange requests with'}
            ]}
        }, {
            ntype    : 'container',
            cls      : ['fm-peer-cards'],
            flex     : 'none',
            layout   : {ntype: 'hbox', align: 'start', wrap: 'wrap'},
            reference: 'peer-cards'
        }],
        /**
         * @member {Object} layout={ntype:'vbox',align:'stretch'}
         * @reactive
         */
        layout: {ntype: 'vbox', align: 'stretch'},
        /**
         * The provider-owned {@link AgentOS.store.ExternalPeers}, injected and never destroyed here.
         * @member {Neo.data.Store|null} store_=null
         * @reactive
         */
        store_: null
    }

    /**
     * Triggered after the store config got changed: moves the listeners and re-seats the cards.
     * @param {Neo.data.Store|null} value    The new Store
     * @param {Neo.data.Store|null} oldValue The previous Store
     * @protected
     */
    afterSetStore(value, oldValue) {
        let me        = this,
            listeners = me.getStoreListeners();

        oldValue?.un(listeners);
        value   ?.on(listeners);

        me.isConstructed && me.syncCards()
    }

    /**
     * @summary Leaves the injected Store to its owner, without this section's listeners.
     */
    destroy() {
        this.store?.un(this.getStoreListeners());

        super.destroy()
    }

    /**
     * @summary The card seated for one alias, or `null`.
     * @param {String} alias The declared alias
     * @returns {AgentOS.view.fleet.roster.peer.CardComponent|null}
     */
    getCard(alias) {
        return this.getReference('peer-cards').items.find(card => card.record?.alias === alias) ?? null
    }

    /**
     * @summary A card's id keys by alias, which the declaration restricts to a DOM-safe token.
     * @param {String} alias The declared alias
     * @returns {String}
     */
    getCardId(alias) {
        return `${this.id}__peer-${alias}`
    }

    /**
     * @summary The one listener set this section seats on its Store, so re-seating and teardown stay symmetric.
     * @returns {Object}
     * @protected
     */
    getStoreListeners() {
        let me = this;

        return {load: me.syncCards, recordChange: me.onStoreRecordChange, scope: me}
    }

    /**
     * @summary Name the section as a region and seat the cards of a Store injected at creation.
     * @param {...*} args
     */
    onConstructed(...args) {
        super.onConstructed(...args);

        Object.assign(this.vdom, {role: 'region', 'aria-label': 'External peers'});

        this.syncCards()
    }

    /**
     * @summary A field change on a held record (a profile switch retiring its exchange) re-renders that card.
     * @param {Object} data The store recordChange event `{fields, record, index, model}`.
     * @protected
     */
    onStoreRecordChange(data) {
        this.getCard(data.record?.alias)?.applyRecord()
    }

    /**
     * @summary Seat one card per record, keyed by alias: a staying peer's card takes the new record, a leaving
     * peer's card is destroyed, a new peer gets a card at its declared position. The section shows while any
     * peer is declared.
     * @protected
     */
    syncCards() {
        let me      = this,
            cards   = me.getReference('peer-cards'),
            records = me.store?.items ?? [],
            aliases = new Set(records.map(record => record.alias)),
            card;

        cards.items.filter(item => !aliases.has(item.record?.alias)).forEach(item => cards.remove(item));

        for (const [index, record] of records.entries()) {
            card = me.getCard(record.alias);

            if (!card) {
                cards.insert(index, {module: CardComponent, id: me.getCardId(record.alias), record})
            } else if (card.record === record) {
                card.applyRecord()
            } else {
                card.record = record
            }
        }

        me.hidden = records.length === 0
    }
}

export default Neo.setupClass(PeerSection);
