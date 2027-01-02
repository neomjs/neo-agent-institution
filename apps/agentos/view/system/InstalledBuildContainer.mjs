import Container from '../../../../node_modules/neo.mjs/src/container/Base.mjs';

const
    ownerNames = Object.freeze({product: 'Fleet Manager', brain: 'Brain', engine: 'Engine'}),
    planeNames = Object.freeze({'mc-server': 'Memory Core Brain', 'kb-server': 'Knowledge Base Brain'}),
    stateCopy  = Object.freeze({
        'no-shell'          : 'Open the installed Fleet Manager app to see its build.',
        'not-packaged'      : 'This is a checkout, not an installed app.',
        'receipt-missing'   : 'The installed app has no build receipt.',
        'receipt-unreadable': 'The installed app’s build receipt could not be read.'
    }),
    checkTime = value => typeof value === 'string' ? `${value.slice(0, 16).replace('T', ' ')}Z` : 'time unavailable',
    comparisonCopy = function(comparison) {
        if (!comparison?.upstream) return comparison?.refreshUnavailable ? 'Dev comparison unavailable; no dated comparison recorded.' : `Not compared: ${comparison?.reason ?? 'no comparison recorded'}.`;

        const {aheadBy, behindBy, checkedAt, upstream} = comparison,
              distance = behindBy ? `${behindBy} commit${behindBy === 1 ? '' : 's'} behind dev${aheadBy ? `, ${aheadBy} ahead` : ''}`
                                  : aheadBy ? `${aheadBy} ahead of dev` : 'Matched dev';

        return `${distance} · ${comparison.source === 'github' ? 'GitHub' : 'build'} ${checkTime(checkedAt)} · dev ${upstream.slice(0, 8)}${comparison.refreshUnavailable ? ' · latest check unavailable' : ''}`
    };

/**
 * @summary The local app package's recorded revisions, clearly separated from the connected plane's.
 * @class AgentOS.view.system.InstalledBuildContainer
 * @extends Neo.container.Base
 */
class InstalledBuildContainer extends Container {
    static config = {
        /** @member {String} className='AgentOS.view.system.InstalledBuildContainer' @protected */
        className: 'AgentOS.view.system.InstalledBuildContainer',
        /** @member {Object} layout @reactive */
        layout: {ntype: 'vbox', align: 'stretch'},
        /** @member {Object[]} items */
        items: [{
            ntype : 'container',
            cls   : ['fm-build-scope'],
            layout: {ntype: 'vbox', align: 'stretch', pack: 'start'},
            items : [{
                ntype: 'component',
                tag  : 'h3',
                cls  : ['fm-system-eyebrow'],
                text : 'Installed app build'
            }, {
                ntype    : 'component',
                reference: 'build-status',
                cls      : ['fm-system-lane-line'],
                text     : 'Reading the installed app’s build receipt…'
            }, ...Object.entries(ownerNames).map(([role, label]) => ({
                ntype    : 'component',
                reference: role,
                cls      : ['fm-system-revision'],
                hidden   : true,
                text     : label
            }))]
        }, {
            ntype : 'container',
            cls   : ['fm-build-scope'],
            layout: {ntype: 'vbox', align: 'stretch', pack: 'start'},
            items : [{
                ntype: 'component',
                tag  : 'h3',
                cls  : ['fm-system-eyebrow'],
                text : 'Connected plane Brain services'
            }, ...Object.entries(planeNames).map(([service, label]) => ({
                ntype    : 'component',
                reference: `plane-${service}`,
                cls      : ['fm-system-revision'],
                text     : `${label}: not observed`
            }))]
        }]
    }

    /** @param {...*} args */
    onConstructed(...args) {
        super.onConstructed(...args);
        this.readBuild()
    }

    /**
     * Render only the scoped deployment picture selected by the System view; a local receipt can
     * never substitute for the answering plane. Distinct Brain services can have distinct cuts.
     * @param {Object[]} services
     * @param {Boolean} observed
     * @param {Boolean} stale
     */
    applyPlaneRevisions(services, observed, stale) {
        for (const [service, label] of Object.entries(planeNames)) {
            const rows = observed ? services.filter(row => row?.serviceKey === service) : [],
                  block = rows.length === 1 ? rows[0].runtimeRevision : null,
                  revision = typeof block?.revision === 'string' && (/^[0-9a-f]{40}$/i.test(block.revision) || block.revision === 'local-build') ? block.revision : null,
                  checkedAt = typeof block?.checkedAt === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(block.checkedAt) && Number.isFinite(Date.parse(block.checkedAt)) ? new Date(block.checkedAt).toISOString() : null,
                  measured = revision !== 'local-build' && revision && checkedAt && block.comparedTo === 'dev' && Number.isSafeInteger(block.behindBy) && block.behindBy >= 0 && !block.reason,
                  comparison = measured ? `${block.behindBy} commit${block.behindBy === 1 ? '' : 's'} behind dev · ${checkTime(checkedAt)}` : 'Dev comparison unavailable',
                  prefix = stale && observed ? 'Last known · ' : '';

            this.getReference(`plane-${service}`).text = `${label}: ${prefix}${revision ? `${revision} · ${comparison}` : observed ? 'revision not reported' : 'not observed'}`
        }
    }

    /** @returns {Promise<void>} */
    async readBuild() {
        const
            me    = this,
            shell = Neo.main?.addon?.ShellPlane;

        let result;
        try {
            result = shell?.installedBuild
                ? await shell.installedBuild({windowId: me.windowId})
                : {state: 'no-shell'}
        } catch {
            result = null
        }
        if (me.isDestroyed) return;

        if (result?.state !== 'available') {
            me.getReference('build-status').text = stateCopy[result?.state] ?? 'The shell did not report the installed app’s build.';
            return
        }

        me.getReference('build-status').text = 'Local package receipt. Comparison times are shown for each owner.';
        for (const [role, label] of Object.entries(ownerNames)) {
            const owner = result.owners?.[role];
            me.getReference(role).set({
                hidden: false,
                text  : `${label}: ${owner?.revision ?? 'revision not recorded'} · ${owner?.committedAt?.slice(0, 10) ?? 'commit date not recorded'} · ${comparisonCopy(owner?.comparison)}`
            })
        }
    }
}

export default Neo.setupClass(InstalledBuildContainer);
