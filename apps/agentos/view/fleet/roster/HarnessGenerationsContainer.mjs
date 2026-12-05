import Button                  from '../../../../../node_modules/neo.mjs/src/button/Base.mjs';
import Component               from '../../../../../node_modules/neo.mjs/src/component/Base.mjs';
import Container               from '../../../../../node_modules/neo.mjs/src/container/Base.mjs';
import HarnessGenerationList   from './HarnessGenerationList.mjs';
import HarnessGenerations      from '../../../util/HarnessGenerations.mjs';
import HarnessGenerationsStore from '../../../store/HarnessGenerations.mjs';

/**
 * @class AgentOS.view.fleet.roster.HarnessGenerationsContainer
 * @extends Neo.container.Base
 *
 * @summary Concise per-family Harness Generations status strip and expandable detail cards inside
 * the Fleet roster. Stays hidden before the first roster admission (`cold`), renders an explicit
 * unsupported note on older Brains that omit `harnessGenerations`, keeps a single compact summary
 * bar when families are healthy, and surfaces any rejected candidate or acquisition failure as a
 * prominent degraded callout plus expanded detail cards so multi-day update stalls cannot stay hidden.
 */
class HarnessGenerationsContainer extends Container {
    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.roster.HarnessGenerationsContainer'
         * @protected
         */
        className: 'AgentOS.view.fleet.roster.HarnessGenerationsContainer',
        /**
         * @member {String} ntype='fm-harness-generations'
         * @protected
         */
        ntype: 'fm-harness-generations',
        /**
         * @member {String[]} baseCls=['fm-harness-generations']
         */
        baseCls: ['fm-harness-generations'],
        /**
         * Hidden while cold (no roster answer yet); reveals on the first live or unsupported answer.
         * @member {Boolean} hidden=true
         * @reactive
         */
        hidden: true,
        /**
         * @member {Object} layout={ntype:'vbox',align:'stretch'}
         * @reactive
         */
        layout: {ntype: 'vbox', align: 'stretch'},
        /**
         * Same-profile roster freshness (`'cold'|'live'|'stale'`). When `'stale'`, retained family
         * chips and callouts stay visible but are explicitly qualified as last reported.
         * @member {String} adapterState_='live'
         * @reactive
         */
        adapterState_: 'live',
        /**
         * Provider-published envelope `{state: 'cold'|'live'|'unsupported', entries: Object[]}` (or a
         * raw `harnessGenerations` array in isolated component fixtures).
         * @member {Object|Object[]|null} harnessGenerations_=null
         * @reactive
         */
        harnessGenerations_: null,
        /**
         * Whether the per-family details drawer is open. Toggleable via the bar's Details button;
         * degraded callouts remain immediately visible in the bar even while collapsed so the
         * roster cards below keep their vertical room.
         * @member {Boolean} expanded_=false
         * @reactive
         */
        expanded_: false,
        /**
         * Optional injected clock (epoch ms) for deterministic relative timestamps in tests.
         * @member {Number|null} now_=null
         * @reactive
         */
        now_: null,
        /**
         * @member {Object[]} items
         */
        items: [{
            ntype    : 'container',
            cls      : ['fm-harness-bar'],
            flex     : 'none',
            layout   : {ntype: 'hbox', align: 'center', wrap: 'wrap'},
            reference: 'harness-bar',
            items    : [{
                module   : Component,
                cls      : ['fm-harness-eyebrow'],
                flex     : 'none',
                reference: 'harness-eyebrow',
                text     : 'Harnesses'
            }, {
                module   : Component,
                cls      : ['fm-harness-stale'],
                flex     : 'none',
                hidden   : true,
                reference: 'harness-stale',
                role     : 'status',
                text     : 'last reported · stale',
                vdom     : {title: 'Roster refresh failed; showing the last reported harness generations until a fresh answer arrives.'}
            }, {
                module   : Component,
                cls      : ['fm-harness-chips'],
                flex     : '1 1 260px',
                reference: 'harness-chips',
                vdom     : {cn: []}
            }, {
                module   : Button,
                cls      : ['fm-harness-toggle'],
                flex     : 'none',
                handler  : 'up.onToggleDetailsClick',
                hidden   : true,
                reference: 'harness-toggle',
                text     : 'Details',
                ui       : 'ghost'
            }]
        }, {
            module   : Component,
            cls      : ['fm-harness-callout'],
            flex     : 'none',
            hidden   : true,
            reference: 'harness-callout',
            role     : 'status',
            text     : ''
        }, {
            ntype    : 'container',
            cls      : ['fm-harness-details'],
            flex     : 'none',
            hidden   : true,
            layout   : {ntype: 'vbox', align: 'stretch'},
            reference: 'harness-details',
            items    : [{
                module   : Component,
                cls      : ['fm-harness-hint'],
                flex     : 'none',
                reference: 'ownership-hint',
                text     : HarnessGenerations.INDEPENDENT_OWNERSHIP_HINT
            }, {
                module   : HarnessGenerationList,
                flex     : 'none',
                reference: 'generation-list'
            }]
        }]
    }

    /**
     * View-owned Store projecting normalized per-family harness generation records into the list.
     * @member {AgentOS.store.HarnessGenerations|null} generationStore=null
     * @protected
     */
    generationStore = null

    /**
     * @summary Seats the view-owned projection Store onto the list and paints any create-time envelope.
     * @param {...*} args
     */
    onConstructed(...args) {
        super.onConstructed(...args);

        let me = this;

        Object.assign(me.vdom, {role: 'region', 'aria-label': 'Harness generations'});

        me.generationStore = Neo.create(HarnessGenerationsStore);
        me.getReference('generation-list').set({
            now  : me.now,
            store: me.generationStore
        });

        me.applyEnvelope()
    }

    /**
     * @param {String} value
     * @param {String} oldValue
     * @protected
     */
    afterSetAdapterState(value, oldValue) {
        this.isConstructed && this.applyEnvelope()
    }

    /**
     * @param {Object|Object[]|null} value
     * @param {Object|Object[]|null} oldValue
     * @protected
     */
    afterSetHarnessGenerations(value, oldValue) {
        this.isConstructed && this.applyEnvelope()
    }

    /**
     * @param {Boolean} value
     * @param {Boolean} oldValue
     * @protected
     */
    afterSetExpanded(value, oldValue) {
        this.isConstructed && this.applyEnvelope()
    }

    /**
     * @param {Number|null} value
     * @param {Number|null} oldValue
     * @protected
     */
    afterSetNow(value, oldValue) {
        let me = this;

        if (me.isConstructed) {
            me.getReference('generation-list').now = value;
            me.applyEnvelope()
        }
    }

    /**
     * @summary Normalizes the bound input into `{state, entries}` whether it came from the provider
     * envelope or a standalone array in tests.
     * @returns {{entries: Object[], state: 'cold'|'live'|'unsupported'}}
     * @protected
     */
    resolveEnvelope() {
        const value = this.harnessGenerations;

        if (!value) {
            return HarnessGenerations.blankEnvelope()
        }

        if (Array.isArray(value)) {
            return HarnessGenerations.envelopeOf(value)
        }

        if (value.state === 'live') {
            return {
                entries: HarnessGenerations.normalizeEntries(value.entries),
                state  : 'live'
            }
        }

        if (value.state === 'unsupported') {
            return {entries: [], state: 'unsupported'}
        }

        return HarnessGenerations.blankEnvelope()
    }

    /**
     * @summary Projects the resolved envelope onto the summary strip, degraded callout, and Store-backed list.
     * @protected
     */
    applyEnvelope() {
        let me        = this,
            envelope  = me.resolveEnvelope(),
            now       = Number.isFinite(me.now) ? me.now : Date.now(),
            stale     = me.adapterState === 'stale',
            stalePill = me.getReference('harness-stale'),
            chips     = me.getReference('harness-chips'),
            toggle    = me.getReference('harness-toggle'),
            callout   = me.getReference('harness-callout'),
            details   = me.getReference('harness-details'),
            attention = HarnessGenerations.hasAttention(envelope);

        if (envelope.state === 'cold') {
            me.hidden = true;
            stalePill.hidden = true;
            me.generationStore.clear();
            return
        }

        me.hidden = false;
        stalePill.hidden = !stale;

        if (envelope.state === 'unsupported') {
            me.cls = ['fm-harness-generations', 'is-unsupported', ...(stale ? ['is-stale'] : [])];
            me.generationStore.clear();

            chips.vdom.cn = [{
                tag  : 'span',
                cls  : ['fm-harness-unsupported'],
                text : HarnessGenerations.UNSUPPORTED_COPY.label,
                title: HarnessGenerations.UNSUPPORTED_COPY.title
            }];
            chips.update();

            toggle.hidden  = true;
            callout.set({hidden: true, text: ''});
            details.hidden = true;
            return
        }

        const
            entries     = envelope.entries,
            hasEntries  = entries.length > 0,
            detailsOpen = hasEntries && me.expanded,
            calloutText = attention ? HarnessGenerations.attentionCallout(entries, {stale}) : '';

        me.cls = ['fm-harness-generations', ...(attention ? ['is-degraded'] : []), ...(stale ? ['is-stale'] : [])];
        me.generationStore.clear();
        hasEntries && me.generationStore.add(entries);

        chips.vdom.cn = hasEntries
            ? entries.map(entry => {
                const chip = HarnessGenerations.describeChip(entry, now, {stale});

                return {
                    tag         : 'span',
                    cls         : ['fm-harness-chip', `is-${entry.tone}`],
                    'aria-label': chip.ariaLabel,
                    text        : chip.text,
                    title       : chip.title
                }
            })
            : [{
                tag : 'span',
                cls : ['fm-harness-empty'],
                text: 'No managed harness families reported.'
            }];
        chips.update();

        toggle.set({
            hidden: !hasEntries,
            text  : detailsOpen ? 'Hide details' : 'Details'
        });
        toggle.changeVdomRootKey('aria-expanded', String(detailsOpen));

        callout.set({
            hidden: !calloutText,
            text  : calloutText
        });

        details.hidden = !detailsOpen
    }

    /**
     * @summary Explicit operator toggle for the per-family generation detail cards.
     */
    onToggleDetailsClick() {
        this.expanded = !this.expanded
    }

    /**
     * @summary Tears down the view-owned projection Store with the container.
     */
    destroy() {
        let me = this;

        if (me.generationStore && !me.generationStore.isDestroyed) {
            me.generationStore.destroy()
        }

        me.generationStore = null;
        super.destroy()
    }
}

export default Neo.setupClass(HarnessGenerationsContainer);
