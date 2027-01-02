import AcpGalleryFlow from '../../../util/AcpGalleryFlow.mjs';
import Button         from '../../../../../node_modules/neo.mjs/src/button/Base.mjs';
import Component      from '../../../../../node_modules/neo.mjs/src/component/Base.mjs';
import Container      from '../../../../../node_modules/neo.mjs/src/container/Base.mjs';

/**
 * @summary Detail inspector panel for a selected ACP registry agent card.
 *
 * Binds declaratively to the gallery's `Neo.state.Provider` (`selectedAgent`), rendering the
 * sanitized picture (or letter fallback), agent name, maker, version, description, unavailability
 * notice, primary CTA ("Give it a seat"), and structured facts (licence, website, download size,
 * and source). Placed after the card list in DOM order so keyboard users tab straight from the
 * selected card onto "Give it a seat".
 *
 * @class AgentOS.view.fleet.instances.AgentGalleryDetailContainer
 * @extends Neo.container.Base
 */
class AgentGalleryDetailContainer extends Container {
    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.instances.AgentGalleryDetailContainer'
         * @protected
         */
        className: 'AgentOS.view.fleet.instances.AgentGalleryDetailContainer',
        /**
         * @member {String} ntype='fm-agent-gallery-detail'
         * @protected
         */
        ntype: 'fm-agent-gallery-detail',
        /**
         * @member {String[]} baseCls=['fm-agent-gallery-detail']
         */
        baseCls: ['fm-agent-gallery-detail'],
        /**
         * Declarative bindings to the parent gallery's `Neo.state.Provider`.
         * @member {Object} bind
         * @reactive
         */
        bind: {
            hidden       : data => !data.selectedAgent?.id,
            selectedAgent: data => data.selectedAgent
        },
        /**
         * @member {Object} layout={ntype:'vbox',align:'stretch'}
         * @reactive
         */
        layout: {ntype: 'vbox', align: 'stretch'},
        /**
         * Selected agent projection mirrored from the gallery's `Neo.state.Provider`.
         * @member {Object|null} selectedAgent_=null
         * @reactive
         */
        selectedAgent_: null,
        /**
         * Detail header, description, unavailability reason, primary CTA, and facts list.
         * @member {Object[]} items
         * @reactive
         */
        items: [{
            ntype : 'container',
            cls   : ['fm-gallery-detail-head'],
            flex  : 'none',
            layout: {ntype: 'hbox', align: 'center'},

            items: [{
                module   : Component,
                cls      : ['fm-gallery-detail-media'],
                flex     : 'none',
                reference: 'detail-media'
            }, {
                ntype : 'container',
                cls   : ['fm-gallery-detail-titles'],
                flex  : 1,
                layout: {ntype: 'vbox', align: 'stretch'},

                items: [{
                    module   : Component,
                    bind     : {text: data => data.selectedAgent?.name || ''},
                    cls      : ['fm-gallery-detail-name'],
                    flex     : 'none',
                    reference: 'detail-name'
                }, {
                    module   : Component,
                    bind     : {
                        text: data => {
                            let agent = data.selectedAgent;

                            if (!agent?.id) {
                                return ''
                            }

                            return agent.version ? `${agent.maker} · v${agent.version}` : agent.maker
                        }
                    },
                    cls      : ['fm-gallery-detail-maker'],
                    flex     : 'none',
                    reference: 'detail-maker'
                }]
            }]
        }, {
            module   : Component,
            bind     : {text: data => data.selectedAgent?.description || ''},
            cls      : ['fm-gallery-detail-desc'],
            flex     : 'none',
            reference: 'detail-description'
        }, {
            module   : Component,
            bind     : {
                hidden: data => data.selectedAgent?.runnable !== false,
                text  : data => data.selectedAgent?.reason || ''
            },
            cls      : ['fm-gallery-detail-unavailable'],
            flex     : 'none',
            reference: 'detail-unavailable',
            role     : 'status'
        }, {
            ntype : 'container',
            cls   : ['fm-gallery-detail-actions'],
            flex  : 'none',
            layout: {ntype: 'hbox', align: 'center', wrap: 'wrap'},

            items: [{
                module   : Button,
                bind     : {disabled: data => !data.selectedAgent?.id || data.selectedAgent?.runnable === false},
                cls      : ['fm-gallery-cta'],
                handler  : 'onGiveSeatClick',
                reference: 'give-seat-button',
                text     : 'Give it a seat'
            }]
        }, {
            module   : Component,
            cls      : ['fm-gallery-detail-facts'],
            flex     : 'none',
            reference: 'detail-facts',
            vdom     : {tag: 'dl', cn: []}
        }]
    }

    /**
     * @summary Syncs the sanitized picture and structured metadata facts when `selectedAgent` updates.
     * @param {Object|null} value    Projected selected agent state
     * @param {Object|null} oldValue Previous projected state
     * @protected
     */
    afterSetSelectedAgent(value, oldValue) {
        if (oldValue !== undefined) {
            this.syncMediaAndFacts(value)
        }
    }

    /**
     * @summary Builds one `<dt>` / `<dd>` pair for the detail facts list. Renders a clickable
     * anchor ONLY when the packaged shell opens that host (`github.com`); every other URL or
     * archive host renders as copyable plain text, matching `roster/peer/CardComponent.mjs`.
     * @param {Object}      data           Fact row inputs
     * @param {String}      data.label     Fact heading label
     * @param {Boolean}     [data.opens]   True when the packaged shell opens `url` externally
     * @param {String|null} [data.subtext] Optional secondary copyable line (e.g. binary archive host)
     * @param {String}      data.text      Operator-facing value text
     * @param {String|null} [data.url]     Optional validated external `https:` URL
     * @returns {Object} VDOM row node
     * @protected
     */
    createFactRow({label, opens=false, subtext=null, text, url=null}) {
        let safeUrl   = AcpGalleryFlow.isSafeExternalUrl(url) ? url.trim() : null,
            canOpen   = Boolean(opens && safeUrl && AcpGalleryFlow.isOpenableExternalUrl(safeUrl)),
            mainNode  = canOpen
                ? {
                    tag   : 'a',
                    cls   : ['fm-gallery-fact-link'],
                    href  : safeUrl,
                    rel   : 'noopener noreferrer',
                    target: '_blank',
                    text,
                    title : safeUrl
                }
                : {
                    tag  : 'span',
                    cls  : ['fm-gallery-fact-text'],
                    text,
                    ...(safeUrl ? {title: safeUrl} : {})
                },
            valueCn   = [mainNode];

        if (subtext) {
            valueCn.push({
                tag : 'span',
                cls : ['fm-gallery-fact-subtext'],
                text: subtext
            })
        }

        return {
            cls: ['fm-gallery-fact-row'],
            cn : [
                {tag: 'dt', cls: ['fm-gallery-fact-label'], text: label},
                {tag: 'dd', cls: ['fm-gallery-fact-value'], cn: valueCn}
            ]
        }
    }

    /**
     * @summary Renders initial picture and facts if a selected agent was seeded at construction.
     * @param {...*} args Arguments passed to `super.onConstructed`
     */
    onConstructed(...args) {
        super.onConstructed(...args);
        this.syncMediaAndFacts(this.selectedAgent)
    }

    /**
     * @summary Paints the masked monochrome SVG icon (or letter fallback) and the four required
     * facts (Licence, Website, Download size, Source).
     * @param {Object|null} agent Projected selected agent state
     * @protected
     */
    syncMediaAndFacts(agent) {
        let me          = this,
            media       = me.getReference('detail-media'),
            facts       = me.getReference('detail-facts'),
            safeIconUri = AcpGalleryFlow.normalizeIconDataUri(agent?.iconDataUri);

        if (media) {
            media.vdom.cn = agent?.id
                ? [safeIconUri
                    ? {
                        tag          : 'span',
                        'aria-hidden': 'true',
                        cls          : ['fm-gallery-detail-icon'],
                        style        : {'--fm-acp-icon': `url("${safeIconUri}")`}
                    }
                    : {tag: 'span', 'aria-hidden': 'true', cls: ['fm-gallery-detail-letter'], text: agent.letter || '?'}]
                : [];
            media.update()
        }

        if (facts) {
            facts.vdom.cn = agent?.id ? [
                me.createFactRow({
                    label: 'Licence',
                    opens: agent.licenseOpens,
                    text : agent.license || 'Not specified',
                    url  : agent.licenseUrl
                }),
                me.createFactRow({
                    label: 'Website',
                    opens: agent.websiteOpens,
                    text : agent.websiteLabel || 'Not listed',
                    url  : agent.website
                }),
                me.createFactRow({
                    label: 'Download size',
                    text : agent.sizeLabel || 'Size not reported'
                }),
                me.createFactRow({
                    label  : 'Source',
                    opens  : agent.sourceOpens,
                    subtext: agent.sourceArchiveHost || null,
                    text   : agent.sourceLabel || 'ACP Registry',
                    url    : agent.sourceUrl
                })
            ] : [];
            facts.update()
        }
    }
}

export default Neo.setupClass(AgentGalleryDetailContainer);
