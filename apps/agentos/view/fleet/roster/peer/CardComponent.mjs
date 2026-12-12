import Component  from '../../../../../../node_modules/neo.mjs/src/component/Base.mjs';
import ViewerTime from '../../../../util/ViewerTime.mjs';

/**
 * @summary One external peer in the Fleet view: an agent the tenant's seats exchange requests with on another
 * platform, which this Fleet does not run.
 *
 * It shows what the tenant declared (alias, channel, link) and what the plane recorded: "last recorded exchange,
 * by <seat>" with its time, "no exchange recorded", or "exchange record unavailable" when the record could not be
 * read. A sibling of {@link AgentOS.view.fleet.roster.card.Container AgentCard}, sharing none of its anatomy: no
 * presence element, state, lifecycle control or selection, because nothing in this design observes the peer
 * itself. The card shows only history a seat recorded.
 *
 * Every string is written as `text`, never `html`: the declaration is tenant-written and the sender a plane
 * value. The link is an anchor only when the shell hands it to the system browser (`linkOpens`, which main
 * sets by the shell's external hand-off rule); otherwise it is plain text the operator can copy, never a
 * control that opens nothing.
 * @class AgentOS.view.fleet.roster.peer.CardComponent
 * @extends Neo.component.Base
 */
class CardComponent extends Component {
    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.roster.peer.CardComponent'
         * @protected
         */
        className: 'AgentOS.view.fleet.roster.peer.CardComponent',
        /**
         * @member {String} ntype='fm-peer-card'
         * @protected
         */
        ntype: 'fm-peer-card',
        /**
         * @member {String[]} baseCls=['fm-peer-card']
         */
        baseCls: ['fm-peer-card'],
        /**
         * The peer: an {@link AgentOS.model.ExternalPeer} record.
         * @member {Object|null} record_=null
         * @reactive
         */
        record_: null,
        /**
         * @member {String} role='group'
         */
        role: 'group',
        /**
         * @member {Object} _vdom
         */
        _vdom:
        {cn: [
            {cls: ['fm-peer-card-kicker'], text: 'External peer · not run by this Fleet'},
            {cls: ['fm-peer-card-head'], cn: [
                {tag: 'span', cls: ['fm-peer-card-alias']},
                {tag: 'span', cls: ['fm-peer-card-channel']},
                {tag: 'span', cls: ['fm-peer-card-link'], removeDom: true}
            ]},
            {cls: ['fm-peer-card-exchange']}
        ]}
    }

    /**
     * Triggered after the record config got changed.
     * @param {Object|null} value    The new record
     * @param {Object|null} oldValue The previous record
     * @protected
     */
    afterSetRecord(value, oldValue) {
        this.applyRecord()
    }

    /**
     * @summary Render the record into the card. Idempotent, and public so a field change on the same record
     * (a profile switch retiring the exchange) re-renders without a new record.
     */
    applyRecord() {
        let me       = this,
            {record} = me,
            vdom     = me.vdom,
            line     = CardComponent.exchangeLine(record);

        vdom.cn[1].cn[0].text = record?.alias   ?? '';
        vdom.cn[1].cn[1].text = record?.channel ?? '';
        vdom.cn[1].cn[2]      = CardComponent.linkNode(record);
        vdom['aria-label']    = record ? `External peer ${record.alias}` : null;

        Object.assign(vdom.cn[2], {cls: ['fm-peer-card-exchange', `is-${line.state}`], text: line.text, title: line.title});

        me.update()
    }

    /**
     * @summary The exchange line for one record: its words, the instant behind them, and the state class.
     * @param {Object|null} record The peer record
     * @returns {{state: String, text: String, title: String|null}}
     */
    static exchangeLine(record) {
        let state = record?.exchangeState ?? 'unavailable',
            time  = state === 'recorded' ? ViewerTime.formatViewerTime(record.exchangeAt) : null;

        if (state === 'recorded') {
            return {
                state,
                text : `last recorded exchange, by ${record.exchangeBy ?? 'an unnamed seat'}${time ? ` · ${time.text}` : ''}`,
                title: time?.title ?? null
            }
        }

        return state === 'none'
            ? {state, text: 'no exchange recorded', title: null}
            : {state: 'unavailable', text: 'exchange record unavailable', title: null}
    }

    /**
     * @summary The link node for one record, worded as host and path (the declaration admits https only): an
     * anchor the shell opens, plain copyable text, or nothing.
     * @param {Object|null} record The peer record
     * @returns {Object} A vdom node.
     */
    static linkNode(record) {
        let link = record?.link ?? null,
            text = link?.replace(/^https:\/\//, '');

        if (!link) {
            return {tag: 'span', cls: ['fm-peer-card-link'], removeDom: true}
        }

        return record.linkOpens
            ? {tag: 'a', cls: ['fm-peer-card-link'], href: link, rel: 'noopener noreferrer', target: '_blank', text, title: link}
            : {tag: 'span', cls: ['fm-peer-card-link', 'is-text'], text, title: link}
    }
}

export default Neo.setupClass(CardComponent);
