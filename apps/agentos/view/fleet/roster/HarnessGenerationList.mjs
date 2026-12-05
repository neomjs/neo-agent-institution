import BaseList           from '../../../../../node_modules/neo.mjs/src/list/Base.mjs';
import HarnessGenerations from '../../../util/HarnessGenerations.mjs';
import NeoArray           from '../../../../../node_modules/neo.mjs/src/util/Array.mjs';

const
    VALID_TONES = new Set(['ok', 'warn', 'bad', 'quiet']),
    safeTone    = tone => VALID_TONES.has(tone) ? tone : 'quiet';

/**
 * @class AgentOS.view.fleet.roster.HarnessGenerationList
 * @extends Neo.list.Base
 *
 * @summary Store-backed list of per-family harness generation cards (`antigravity`, `claude-desktop`,
 * `codex-desktop`). Renders every version, timestamp, opt-in gate, rejection reason, and recent
 * rejection entry via plain VDOM text nodes so refusal paths and codes never reach raw HTML.
 */
class HarnessGenerationList extends BaseList {
    static config = {
        /**
         * @member {String} className='AgentOS.view.fleet.roster.HarnessGenerationList'
         * @protected
         */
        className: 'AgentOS.view.fleet.roster.HarnessGenerationList',
        /**
         * @member {String} ntype='fm-harness-generation-list'
         * @protected
         */
        ntype: 'fm-harness-generation-list',
        /**
         * @member {String[]} baseCls=['fm-harness-generation-list','neo-list']
         */
        baseCls: ['fm-harness-generation-list', 'neo-list'],
        /**
         * The owning container creates and destroys the projection Store.
         * @member {Boolean} autoDestroyStore=false
         */
        autoDestroyStore: false,
        /**
         * Informational status cards are never a selection target.
         * @member {Boolean} disableSelection=true
         * @reactive
         */
        disableSelection: true,
        /**
         * Optional injected clock (epoch ms) for deterministic relative check-age formatting.
         * @member {Number|null} now_=null
         * @reactive
         */
        now_: null
    }

    /**
     * Re-renders relative check ages when the injected clock changes.
     * @param {Number|null} value
     * @param {Number|null} oldValue
     * @protected
     */
    afterSetNow(value, oldValue) {
        this.isConstructed && this.store && this.createItems()
    }

    /**
     * @summary Stamps each family row with its closed tone class (`is-ok`, `is-warn`, `is-bad`, `is-quiet`).
     * @param {Object} record
     * @param {Number} index
     * @returns {Object|null}
     */
    createItem(record, index) {
        const item = super.createItem(record, index);

        if (item) {
            NeoArray.add(item.cls, ['fm-harness-card', `is-${safeTone(record.tone)}`])
        }

        return item
    }

    /**
     * @summary Builds the pure-text card VDOM for one managed harness family record.
     * @param {Object} record
     * @param {Number} index
     * @returns {Object[]}
     */
    createItemContent(record, index) {
        const
            me       = this,
            id       = me.getItemId(me.getRecordId(record)),
            now      = Number.isFinite(me.now) ? me.now : Date.now(),
            tone     = safeTone(record.tone),
            checked  = HarnessGenerations.formatCheckedAt(record.lastCheckAt, now),
            factRows = [
                {tag: 'dt', id: `${id}__selected-label`, text: 'Selected'},
                {tag: 'dd', id: `${id}__selected`,       text: record.selectedVersion ?? 'none admitted'}
            ];

        if (record.candidateVersion) {
            const
                historical = ['not opted in', 'unavailable', 'failed', 'checking', 'no source'].includes(record.badge) && Boolean(record.outcome),
                candLabel  = historical ? 'Prior candidate' : 'Candidate',
                candText   = historical ? `${record.candidateVersion} (${record.outcome})` : record.candidateVersion;

            factRows.push(
                {tag: 'dt', id: `${id}__candidate-label`, text: candLabel},
                {tag: 'dd', id: `${id}__candidate`,       text: candText}
            )
        }

        factRows.push(
            {tag: 'dt', id: `${id}__checked-label`, text: 'Last check'},
            {tag: 'dd', id: `${id}__checked`,       text: checked.text.replace(/^checked\s+/, ''), ...(checked.title ? {title: checked.title} : {})}
        );

        const children = [{
            tag: 'div',
            id : `${id}__head`,
            cls: ['fm-harness-card-head'],
            cn : [
                {tag: 'span', id: `${id}__family`, cls: ['fm-harness-card-family'], text: record.label ?? record.family},
                {tag: 'span', id: `${id}__badge`,  cls: ['fm-harness-card-badge', `is-${tone}`], text: record.badge ?? record.state}
            ]
        }, {
            tag: 'dl',
            id : `${id}__facts`,
            cls: ['fm-harness-card-facts'],
            cn : factRows
        }];

        if (!record.optedIn || record.optInReason) {
            const gateText = record.optInReason
                ? `Host gate: ${record.optInReason}`
                : 'Auto-acquisition is not opted in for this family.';

            children.push({
                tag : 'p',
                id  : `${id}__optin`,
                cls : ['fm-harness-card-optin'],
                text: gateText
            })
        }

        if (record.attention) {
            const
                target    = record.badge === 'rejected' && record.candidateVersion ? ` ${record.candidateVersion}` : '',
                reason    = record.statusReason ? ` · ${record.statusReason}` : '',
                alertText = `⚠ ${record.badge}${target}${reason}`;

            children.push({
                tag : 'p',
                id  : `${id}__alert`,
                cls : ['fm-harness-card-alert'],
                role: 'status',
                text: alertText
            })
        }

        const rejections = Array.isArray(record.recentRejections) ? record.recentRejections : [];

        if (rejections.length > 0) {
            children.push({
                tag: 'div',
                id : `${id}__rejections`,
                cls: ['fm-harness-card-rejections'],
                cn : [{
                    tag : 'div',
                    id  : `${id}__rejections-label`,
                    cls : ['fm-harness-card-rejections-label'],
                    text: 'Recent rejections'
                }, {
                    tag: 'ul',
                    id : `${id}__rejections-list`,
                    cls: ['fm-harness-card-rejections-list'],
                    cn : rejections.map((rejection, rejIndex) => {
                        const
                            rejChecked = rejection.at ? HarnessGenerations.formatCheckedAt(rejection.at, now) : null,
                            parts      = [rejection.version, rejection.reason, rejChecked?.text].filter(Boolean);

                        return {
                            tag : 'li',
                            id  : `${id}__rejection-${rejIndex}`,
                            cls : ['fm-harness-card-rejection-item'],
                            text: parts.join(' · '),
                            ...(rejection.at ? {title: rejection.at} : {})
                        }
                    })
                }]
            })
        }

        return children
    }
}

export default Neo.setupClass(HarnessGenerationList);
