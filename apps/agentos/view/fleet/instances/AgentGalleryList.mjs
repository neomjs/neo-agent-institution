import AcpGalleryFlow from '../../../util/AcpGalleryFlow.mjs';
import BaseList       from '../../../../../node_modules/neo.mjs/src/list/Base.mjs';

/**
 * @summary Store-bound card gallery list for ACP registry coding agents.
 *
 * Extends `Neo.list.Base` so selection (`Neo.selection.ListModel`), roving tabindex, and arrow-key
 * navigation (`Neo.main.addon.Navigator`) stay native to Neo.mjs. Each card renders a Fleet-cleaned
 * SVG icon (`data:image/svg+xml`) or a single-letter fallback, agent name, maker, one-line summary,
 * and an unavailability reason when `!runnable`. Unavailable cards stay visible, greyed, focusable,
 * and carry an accessible name pairing name and state (e.g. `"Goose, not available for Windows"`).
 *
 * @class AgentOS.view.fleet.instances.AgentGalleryList
 * @extends Neo.list.Base
 */
class AgentGalleryList extends BaseList {
    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.instances.AgentGalleryList'
         * @protected
         */
        className: 'AgentOS.view.fleet.instances.AgentGalleryList',
        /**
         * @member {String} ntype='fm-agent-gallery-list'
         * @protected
         */
        ntype: 'fm-agent-gallery-list',
        /**
         * The parent gallery's state provider owns the store lifecycle.
         * @member {Boolean} autoDestroyStore=false
         */
        autoDestroyStore: false,
        /**
         * @member {String[]} baseCls=['fm-agent-gallery-list','neo-list']
         */
        baseCls: ['fm-agent-gallery-list', 'neo-list'],
        /**
         * Keep unavailable (`!runnable`) cards focusable and inspectable instead of marking them
         * `neo-disabled` (which excludes items from navigation).
         * @member {String} disabledField='__neverDisabled'
         */
        disabledField: '__neverDisabled',
        /**
         * Card content is structured VDOM rather than raw highlighted HTML strings.
         * @member {Boolean} highlightFilterValue=false
         */
        highlightFilterValue: false,
        /**
         * @member {Object} _vdom
         */
        _vdom:
        {tag: 'ul', 'aria-label': 'Coding agents', role: 'listbox', cn: []}
    }

    /**
     * ARIA role applied to each rendered card item.
     * @member {String} itemRole='option'
     */
    itemRole = 'option'

    /**
     * @summary Registers grid-friendly horizontal arrow and Space key handling alongside Navigator.
     * @param {Object} config Component configuration
     */
    construct(config) {
        super.construct(config);

        let me = this;

        me.addDomListeners({
            keydown: me.onListKeyDown,
            scope  : me
        })
    }

    /**
     * @summary Builds the badge VDOM node for installed, free-to-start, or unavailable states.
     * @param {Object} record Gallery agent record
     * @returns {Object|null} Badge VDOM node, or null when no badge applies
     * @protected
     */
    createBadgeNode(record) {
        if (record.runnable === false) {
            return {tag: 'span', cls: ['fm-gallery-card-badge', 'is-unavailable'], text: 'Unavailable'}
        }

        if (record.alreadyInstalled) {
            return {tag: 'span', cls: ['fm-gallery-card-badge', 'is-installed'], text: 'Installed'}
        }

        if (record.group === 'free' || record.freeToStart) {
            return {tag: 'span', cls: ['fm-gallery-card-badge', 'is-free'], text: 'Free start'}
        }

        return null
    }

    /**
     * @summary Renders one gallery card item with accessible name, sanitized SVG or letter icon,
     * name, maker, one-line description, and unavailability reason when applicable.
     * @param {Object} record An {@link AgentOS.model.AcpRegistryAgent} record
     * @returns {Object} List item VDOM descriptor merged onto the `<li>`
     */
    createItemContent(record) {
        let me          = this,
            unavailable = record.runnable === false,
            safeIconUri = AcpGalleryFlow.sanitizeSvgDataUri(record.iconDataUri),
            badge       = me.createBadgeNode(record),
            mediaNode   = safeIconUri
                ? {tag: 'img', alt: '', 'aria-hidden': 'true', cls: ['fm-gallery-card-icon'], src: safeIconUri}
                : {tag: 'span', 'aria-hidden': 'true', cls: ['fm-gallery-card-letter'], text: AcpGalleryFlow.letterFor(record)},
            bodyNodes   = [{
                cls: ['fm-gallery-card-head'],
                cn : [
                    {tag: 'span', cls: ['fm-gallery-card-name'], text: record.name || record.id},
                    ...(badge ? [badge] : [])
                ]
            }, {
                tag: 'span',
                cls: ['fm-gallery-card-maker'],
                text: record.maker || 'Community'
            }, {
                tag: 'span',
                cls: ['fm-gallery-card-desc'],
                text: record.description || ''
            }];

        if (unavailable) {
            bodyNodes.push({
                tag: 'span',
                cls: ['fm-gallery-card-reason'],
                text: record.reason || 'Not available on this machine'
            })
        }

        return {
            'aria-label'   : AcpGalleryFlow.accessibleNameFor(record),
            cls            : ['fm-gallery-card', `is-group-${record.group || 'other'}`, ...(unavailable ? ['is-unavailable'] : [])],
            'data-agent-id': record.id,
            cn             : [{
                cls: ['fm-gallery-card-media'],
                cn : [mediaNode]
            }, {
                cls: ['fm-gallery-card-body'],
                cn : bodyNodes
            }]
        }
    }

    /**
     * @summary Moves keyboard focus to the first visible card in the gallery list.
     */
    focusFirstItem() {
        let me    = this,
            first = me.store?.getAt(0);

        if (first) {
            me.focusIndex = 0;
            me.focus(me.getItemId(me.getRecordId(first)))
        }
    }

    /**
     * @summary Supports Left/Right arrow stepping across grid columns and Space key card selection.
     * @param {Object} data Serialized DOM keydown event
     * @protected
     */
    onListKeyDown(data) {
        let me    = this,
            count = me.store?.getCount() ?? 0,
            key   = data.key,
            current, nextIndex, record;

        if (!count || ![' ', 'ArrowLeft', 'ArrowRight'].includes(key)) {
            return
        }

        current = Number.isInteger(me.focusIndex) && me.focusIndex >= 0 ? me.focusIndex : 0;

        if (key === ' ') {
            record = me.store.getAt(current);

            if (record) {
                me.selectItem(record);
                me.fire('itemClick', {record})
            }

            return
        }

        nextIndex = key === 'ArrowRight'
            ? Math.min(count - 1, current + 1)
            : Math.max(0, current - 1);

        if (nextIndex !== current) {
            record        = me.store.getAt(nextIndex);
            me.focusIndex = nextIndex;
            record && me.focus(me.getItemId(me.getRecordId(record)))
        }
    }
}

export default Neo.setupClass(AgentGalleryList);
